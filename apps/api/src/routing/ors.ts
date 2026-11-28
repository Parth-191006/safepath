import type { LatLon } from '../geo';
import { RouterError, type RawRoute, type RouteRequest } from './types';

export const DEFAULT_ORS_BASE_URL = 'https://api.openrouteservice.org';
export const ORS_PROFILES = ['foot-walking', 'cycling-regular', 'driving-car'] as const;
export type OrsProfile = (typeof ORS_PROFILES)[number];

export interface OrsOptions {
  apiKey: string;
  profile: OrsProfile;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Up to 3 alternatives; ORS supports 2 by default, 3 with explicit parameters. */
  alternatives?: number;
}

export function buildOrsBody(
  request: RouteRequest,
  alternatives: number,
): Record<string, unknown> {
  return {
    coordinates: [
      [request.origin.lon, request.origin.lat],
      [request.destination.lon, request.destination.lat],
    ],
    alternative_routes: {
      target_count: alternatives,
      weight_factor: 1.4,
      share_factor: 0.6,
    },
    instructions: false,
    units: 'm',
  };
}

/** Parses the ORS GeoJSON directions payload. Throws RouterError on anything unexpected. */
export function parseOrsResponse(payload: unknown): RawRoute[] {
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length === 0) {
    throw new RouterError('OpenRouteService returned no routes');
  }

  const routes: RawRoute[] = [];
  features.forEach((feature, index) => {
    const summary = (feature as { properties?: { summary?: { duration?: number; distance?: number } } }).properties
      ?.summary;
    const coordinates = (feature as { geometry?: { coordinates?: unknown } }).geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) return;

    const points: LatLon[] = [];
    for (const pair of coordinates) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const [lon, lat] = pair as [number, number];
      if (typeof lon !== 'number' || typeof lat !== 'number') continue;
      points.push({ lat, lon });
    }
    if (points.length < 2) return;

    const durationSeconds = typeof summary?.duration === 'number' ? summary.duration : Number.NaN;
    routes.push({
      id: `ors-${index + 1}`,
      name: `OpenRouteService alternative ${index + 1}`,
      durationMinutes: Number.isFinite(durationSeconds) ? Math.round((durationSeconds / 60) * 10) / 10 : 0,
      coordinates: points,
    });
  });

  if (routes.length === 0) throw new RouterError('OpenRouteService response contained no usable geometry');
  return routes;
}

export async function fetchOrsRoutes(request: RouteRequest, options: OrsOptions): Promise<RawRoute[]> {
  if (!options.apiKey) throw new RouterError('ORS_API_KEY is not configured', 500);

  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = options.baseUrl ?? DEFAULT_ORS_BASE_URL;
  const url = `${baseUrl.replace(/\/$/, '')}/v2/directions/${options.profile}/geojson`;
  const alternatives = Math.min(3, Math.max(2, options.alternatives ?? 3));

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        // ORS expects the raw API key in Authorization, not a Bearer token.
        authorization: options.apiKey,
        'content-type': 'application/json',
        accept: 'application/geo+json, application/json',
      },
      body: JSON.stringify(buildOrsBody(request, alternatives)),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    throw new RouterError(
      `Could not reach OpenRouteService: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const suffix = detail ? ` — ${detail.slice(0, 200)}` : '';
    if (response.status === 401 || response.status === 403) {
      throw new RouterError(`OpenRouteService rejected the API key (${response.status})${suffix}`, 502);
    }
    if (response.status === 429) {
      throw new RouterError(`OpenRouteService rate limit reached (429)${suffix}`, 503);
    }
    throw new RouterError(`OpenRouteService responded ${response.status}${suffix}`);
  }

  const payload = (await response.json()) as unknown;
  return parseOrsResponse(payload);
}
