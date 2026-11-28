import type { Request, RequestHandler, Response } from 'express';
import {
  SAFETY_DISCLAIMER,
  scoreAndRankRoutes,
  resolveTimeOfDay,
  type RankedRoute,
  type RouteCandidate,
} from '@safepath/scoring';
import { z } from 'zod';
import type { City } from '../city';
import type { StoredSegment } from '../db/segments';
import type { LatLon } from '../geo';
import { planLocalRoutes, WALKING_SPEED_MPS } from './localGraph';
import { mapGeometryToSegments } from './mapSegments';
import { segmentFeatures, type CityNetwork, type CityNetworkStore } from './network';
import { fetchOrsRoutes, ORS_PROFILES, type OrsProfile } from './ors';
import { RouterError, type RawRoute, type RouterName } from './types';

export const routeRequestSchema = z.object({
  origin: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  destination: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  /** ISO timestamp with offset; defaults to the server clock. */
  at: z.string().datetime({ offset: true }).optional(),
  profile: z.enum(ORS_PROFILES).optional(),
  alternatives: z.number().int().min(2).max(3).optional(),
});

const MAX_SEGMENTS_PER_ROUTE = 400;

export interface RouteHandlerDependencies {
  city: City;
  store: CityNetworkStore;
  now: () => Date;
  /** Test seam: bypass the real ORS client. */
  orsRouteFetcher?: typeof fetchOrsRoutes;
}

function isInsideBbox(point: LatLon, city: City): boolean {
  const { south, west, north, east } = city.bbox;
  return point.lat >= south && point.lat <= north && point.lon >= west && point.lon <= east;
}

/** Ray-cast-free simplification: consecutive duplicate points removed. */
function geometryOf(segments: StoredSegment[]): LatLon[] {
  const coordinates: LatLon[] = [];
  for (const segment of segments) {
    for (const point of segment.geometry) {
      const last = coordinates[coordinates.length - 1];
      if (last && last.lat === point.lat && last.lon === point.lon) continue;
      coordinates.push(point);
    }
  }
  return coordinates;
}

function serializeRoute(route: RankedRoute, segments: StoredSegment[]) {
  return {
    label: route.label,
    routeId: route.routeId,
    name: route.name,
    score: route.score,
    effectiveScore: route.effectiveScore,
    confidence: route.confidence,
    confidenceLevel: route.confidenceLevel,
    durationMinutes: route.durationMinutes,
    extraMinutes: route.extraMinutes,
    lengthMeters: route.lengthMeters,
    detourPenalty: route.detourPenalty,
    lowSegmentPenalty: route.lowSegmentPenalty,
    reason: route.reason,
    warnings: route.warnings,
    drivers: route.drivers,
    geometry: {
      type: 'LineString' as const,
      coordinates: geometryOf(segments).map((point) => [point.lon, point.lat]),
    },
    segments: route.segmentScores.map((segment) => ({
      id: segment.segmentId,
      score: segment.score,
      confidence: segment.confidence,
      lengthMeters: segment.lengthMeters,
      factors: segment.factors,
    })),
  };
}

/**
 * POST /api/routes
 *
 * Router choice: OpenRouteService when ORS_API_KEY is set, otherwise the local
 * road-graph router over the ingested OSM segments. The response always says which
 * one ran, so a local approximation is never presented as ORS output.
 */
export function createRoutesHandler(deps: RouteHandlerDependencies): RequestHandler {
  const fetchOrs = deps.orsRouteFetcher ?? fetchOrsRoutes;

  return async (req: Request, res: Response) => {
    try {
      const parsed = routeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'invalid_request',
          issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
        });
        return;
      }

      const body = parsed.data;
      const origin: LatLon = { lat: body.origin.lat, lon: body.origin.lon };
      const destination: LatLon = { lat: body.destination.lat, lon: body.destination.lon };

      if (!isInsideBbox(origin, deps.city) || !isInsideBbox(destination, deps.city)) {
        res.status(422).json({
          error: 'outside_city',
          message: `SafePath only has data for ${deps.city.name}. Both points must be inside the city bbox.`,
        });
        return;
      }

      const at = body.at ? new Date(body.at) : deps.now();
      if (Number.isNaN(at.getTime())) {
        res.status(400).json({ error: 'invalid_request', issues: ['at: invalid timestamp'] });
        return;
      }

      const network: CityNetwork = deps.store.get(deps.city);
      if (network.segments.length === 0) {
        res.status(503).json({
          error: 'no_city_data',
          message: `No segments ingested for ${deps.city.id}. Run: npm run ingest -- --city=${deps.city.id}`,
        });
        return;
      }

      const timeOfDay = resolveTimeOfDay(at, deps.city.timeZone);
      const notes: string[] = [];
      const profile: OrsProfile = body.profile ?? 'foot-walking';
      const orsKey = process.env.ORS_API_KEY?.trim();

      let rawRoutes: RawRoute[];
      let router: RouterName;

      if (orsKey) {
        rawRoutes = await fetchOrs(
          { origin, destination },
          { apiKey: orsKey, profile, alternatives: body.alternatives ?? 3 },
        );
        router = 'openrouteservice';
      } else {
        rawRoutes = planLocalRoutes(network, origin, destination);
        router = 'local-graph';
        notes.push(
          `ORS_API_KEY is not set, so this used the local road-graph router over the ingested OSM segments ` +
            `(distance-only, ${WALKING_SPEED_MPS} m/s walking speed). Set ORS_API_KEY for road-accurate alternatives.`,
        );
      }

      const prepared: Array<{ raw: RawRoute; segments: StoredSegment[] }> = [];
      for (const raw of rawRoutes) {
        const segmentIds = raw.segmentIds ?? mapGeometryToSegments(network, raw.coordinates);
        const stored = [...new Set(segmentIds)]
          .slice(0, MAX_SEGMENTS_PER_ROUTE)
          .map((id) => network.byId.get(id))
          .filter((segment): segment is StoredSegment => segment !== undefined);
        if (stored.length === 0) continue;
        prepared.push({ raw, segments: stored });
      }

      if (prepared.length === 0) {
        res.status(404).json({
          error: 'no_route',
          message:
            'No route could be built between these points inside the ingested network. ' +
            'Try points closer to a mapped road, or re-ingest the city.',
        });
        return;
      }

      // Tell the user when their origin/destination had to move to a routable street.
      const snap = prepared[0]?.raw.snapMeters;
      if (snap && Math.max(snap.origin, snap.destination) > 75) {
        notes.push(
          `Origin snapped ${snap.origin} m and destination ${snap.destination} m to the nearest connected street ` +
            '(OpenStreetMap coverage is sparse here), so the walk starts and ends slightly off your pins.',
        );
      }

      const candidates: RouteCandidate[] = prepared.map(({ raw, segments }) => ({
        id: raw.id,
        ...(raw.name === undefined ? {} : { name: raw.name }),
        durationMinutes: raw.durationMinutes,
        segments: segments.map((segment) => segmentFeatures(network, segment.id, at)),
      }));

      const ranked = scoreAndRankRoutes(candidates, timeOfDay);
      const segmentsByRoute = new Map(prepared.map((entry) => [entry.raw.id, entry.segments]));

      if (ranked.length === 0) {
        res.status(404).json({ error: 'no_route', message: 'Routes were found but none could be scored.' });
        return;
      }

      res.json({
        city: deps.city.id,
        cityName: deps.city.name,
        timeZone: deps.city.timeZone,
        timeOfDay,
        at: at.toISOString(),
        router,
        profile: router === 'openrouteservice' ? profile : 'foot-walking',
        disclaimer: SAFETY_DISCLAIMER,
        notes,
        routes: ranked.map((route) => serializeRoute(route, segmentsByRoute.get(route.routeId) ?? [])),
      });
    } catch (error) {
      if (error instanceof RouterError) {
        res.status(error.status).json({ error: 'router_error', message: error.message });
        return;
      }
      console.error('[api] route scoring failed', error);
      res.status(500).json({ error: 'internal_error' });
    }
  };
}
