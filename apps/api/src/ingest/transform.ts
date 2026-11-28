import type { LitTag, RoadClass, SegmentFeatures } from '@safepath/scoring';
import type { City } from '../city';
import {
  centroidOf,
  distancePointToSegmentMeters,
  haversineMeters,
  lineLengthMeters,
  midpointOfLine,
  splitLine,
  type LatLon,
  type LineSegment,
} from '../geo';
import { SpatialGrid } from '../grid';
import type { SafeSpotKind } from '../db/safeSpots';

/** One Overpass element, loosely typed — Overpass omits fields per element type. */
export interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  /** Way geometry (from `out geom`). */
  geometry?: LatLon[];
  /** OSM node ids for a way — the connectivity signal used for dead ends. */
  nodes?: number[];
}

export interface IngestedSegment extends SegmentFeatures {
  city: string;
  osmWayId: number;
  sequence: number;
  centroid: LatLon;
  geometry: LatLon[];
  ingestedAt: string;
}

export interface IngestedSafeSpot {
  id: string;
  city: string;
  kind: SafeSpotKind;
  name: string | null;
  lat: number;
  lon: number;
  is24x7: boolean;
  openingHours: string | null;
  source: string;
}

export interface TransformStats {
  elements: number;
  highwayWays: number;
  segments: number;
  safeSpots: number;
  lamps: number;
  pois: number;
  transitStops: number;
  roadKm: number;
  litTaggedWays: number;
  poiPerRoadKm: number;
  /** 'too-sparse' means POI mapping is too thin to call "no shops here" — features become unknown. */
  poiCoverage: 'ok' | 'too-sparse' | 'no-data';
}

export interface IngestResult {
  segments: IngestedSegment[];
  safeSpots: IngestedSafeSpot[];
  stats: TransformStats;
}

export interface TransformOptions {
  segmentLengthMeters: number;
  lampRadiusMeters: number;
  poiRadiusMeters: number;
  openPoiRadiusMeters: number;
  transitRadiusMeters: number;
  parkRadiusMeters: number;
  deadEndRadiusMeters: number;
  maxMainRoadSearchMeters: number;
  maxSafeSpotSearchMeters: number;
  mainRoadClasses: RoadClass[];
  /** POIs per km of road below which we do not trust local "zero shops" as evidence. */
  minPoiPerRoadKm: number;
}

export const DEFAULT_TRANSFORM_OPTIONS: TransformOptions = {
  segmentLengthMeters: 75,
  lampRadiusMeters: 40,
  poiRadiusMeters: 100,
  openPoiRadiusMeters: 150,
  transitRadiusMeters: 200,
  parkRadiusMeters: 30,
  deadEndRadiusMeters: 120,
  maxMainRoadSearchMeters: 400,
  maxSafeSpotSearchMeters: 2000,
  mainRoadClasses: ['primary', 'secondary'],
  minPoiPerRoadKm: 1,
};

const ROAD_CLASS_BY_HIGHWAY: Record<string, RoadClass> = {
  motorway: 'primary',
  trunk: 'primary',
  primary: 'primary',
  secondary: 'secondary',
  tertiary: 'tertiary',
  unclassified: 'residential',
  residential: 'residential',
  living_street: 'livingStreet',
  service: 'service',
  pedestrian: 'pedestrian',
  footway: 'footway',
  path: 'path',
  steps: 'footway',
};

const POI_AMENITIES = new Set([
  'restaurant',
  'cafe',
  'bank',
  'atm',
  'marketplace',
  'place_of_worship',
  'community_centre',
  'pharmacy',
  'fuel',
  'police',
  'hospital',
  'bus_station',
  'taxi',
  'bus_stop',
]);

const SAFE_SPOT_AMENITIES: Record<string, SafeSpotKind> = {
  police: 'police',
  hospital: 'hospital',
  pharmacy: 'pharmacy',
  fuel: 'fuel',
};

/**
 * Turn raw OSM elements into scorable segments + safe spots.
 *
 * Everything here is pure: the network fetch and the database live elsewhere, so
 * this transformation is unit-tested against a small synthetic OSM payload.
 *
 * Known approximations (documented in the README):
 *  - POI/lamp/transit proximity is measured from the chunk midpoint.
 *  - Distance-to-main-road is exact for the nearest candidate segment, capped.
 *  - Parking, footpaths without `lit` and polygons other than parks are ignored.
 */
export function transformOsm(
  elements: OverpassElement[],
  city: City,
  options: Partial<TransformOptions> = {},
): IngestResult {
  const opts: TransformOptions = { ...DEFAULT_TRANSFORM_OPTIONS, ...options };
  const origin = city.center;
  const ingestedAt = new Date().toISOString();

  const nodes = elements.filter(
    (element): element is OverpassElement & { lat: number; lon: number } =>
      element.type === 'node' && typeof element.lat === 'number' && typeof element.lon === 'number',
  );
  const ways = elements.filter(
    (element): element is OverpassElement & { geometry: LatLon[] } =>
      element.type === 'way' && Array.isArray(element.geometry) && element.geometry.length >= 2,
  );

  const highwayWays = ways.filter((way) => {
    const highway = way.tags?.highway;
    return highway !== undefined && ROAD_CLASS_BY_HIGHWAY[highway] !== undefined;
  });

  const lampNodes = nodes.filter((node) => node.tags?.highway === 'lamp');
  const poiNodes = nodes.filter((node) => isPoi(node.tags));
  const transitNodes = nodes.filter((node) => isTransit(node.tags));
  const parkWays = ways.filter(
    (way) => way.tags?.leisure === 'park' || way.tags?.landuse === 'construction',
  );

  let roadMeters = 0;
  for (const way of highwayWays) roadMeters += lineLengthMeters(way.geometry);
  const roadKm = roadMeters / 1000;
  const poiPerRoadKm = roadKm > 0 ? poiNodes.length / roadKm : 0;

  const hasLampData = lampNodes.length > 0;
  const hasPoiData = poiNodes.length > 0;
  const hasTransitData = transitNodes.length > 0;
  const hasParkData = parkWays.length > 0;
  const hasSafeSpotData =
    nodes.some((node) => safeSpotKindFor(node.tags) !== null) ||
    ways.some((way) => safeSpotKindFor(way.tags) !== null);

  // Absence of mapped shops is not evidence of an empty street. When OSM POI
  // coverage for the city is this thin, local zeroes would be false negatives,
  // so the features are stored as unknown and the score stays neutral.
  const poiCoverage: TransformStats['poiCoverage'] = !hasPoiData
    ? 'no-data'
    : poiPerRoadKm >= opts.minPoiPerRoadKm
      ? 'ok'
      : 'too-sparse';
  const usePoiFeatures = poiCoverage === 'ok';

  const lampGrid = new SpatialGrid<LatLon>(origin, 150);
  for (const node of lampNodes) lampGrid.insert({ lat: node.lat, lon: node.lon }, { lat: node.lat, lon: node.lon });

  const poiGrid = new SpatialGrid<LatLon>(origin, 150);
  for (const node of poiNodes) poiGrid.insert({ lat: node.lat, lon: node.lon }, { lat: node.lat, lon: node.lon });

  const transitGrid = new SpatialGrid<LatLon>(origin, 200);
  for (const node of transitNodes) transitGrid.insert({ lat: node.lat, lon: node.lon }, { lat: node.lat, lon: node.lon });

  const safeSpotGrid = new SpatialGrid<StoredPoint>(origin, 500);
  const safeSpots: IngestedSafeSpot[] = [];

  for (const node of nodes) {
    const kind = safeSpotKindFor(node.tags);
    if (!kind) continue;
    const spot: IngestedSafeSpot = {
      id: `osm-n${node.id}`,
      city: city.id,
      kind,
      name: node.tags?.name ?? null,
      lat: node.lat,
      lon: node.lon,
      is24x7: is24x7(node.tags),
      openingHours: node.tags?.opening_hours ?? null,
      source: 'osm',
    };
    safeSpots.push(spot);
    safeSpotGrid.insert({ lat: spot.lat, lon: spot.lon }, { lat: spot.lat, lon: spot.lon });
  }

  for (const way of ways) {
    const kind = safeSpotKindFor(way.tags);
    if (!kind) continue;
    const center = centroidOf(way.geometry);
    const spot: IngestedSafeSpot = {
      id: `osm-w${way.id}`,
      city: city.id,
      kind,
      name: way.tags?.name ?? null,
      lat: center.lat,
      lon: center.lon,
      is24x7: is24x7(way.tags),
      openingHours: way.tags?.opening_hours ?? null,
      source: 'osm',
    };
    safeSpots.push(spot);
    safeSpotGrid.insert(center, center);
  }

  const mainRoadGrid = new SpatialGrid<LineSegment>(origin, 400);
  for (const way of highwayWays) {
    const roadClass = ROAD_CLASS_BY_HIGHWAY[way.tags?.highway ?? ''] ?? 'other';
    if (!opts.mainRoadClasses.includes(roadClass)) continue;
    for (const segment of segmentsOf(way.geometry)) mainRoadGrid.insertBox(segment.a, segment.b, segment);
  }

  const parkGrid = new SpatialGrid<LineSegment>(origin, 150);
  for (const way of parkWays) {
    for (const segment of segmentsOf(way.geometry)) parkGrid.insertBox(segment.a, segment.b, segment);
  }

  // Dead ends use OSM node ids: a way's terminal node counts as a dead end only
  // when no other way uses that node. A coordinate-only degree over-reports badly
  // (a street meeting another mid-way looks unconnected), which penalised
  // isolation on a third of Nashik's network in the first ingest run.
  const nodeWays = highwayWays.filter((way) => Array.isArray(way.nodes) && way.nodes.length >= 2);
  const terminalEndpointsByWay = new Map<number, LatLon[]>();

  if (nodeWays.length > 0) {
    const nodeUsage = new Map<number, number>();
    for (const way of nodeWays) {
      for (const nodeId of way.nodes!) nodeUsage.set(nodeId, (nodeUsage.get(nodeId) ?? 0) + 1);
    }
    for (const way of nodeWays) {
      const ids = way.nodes!;
      const terminals: LatLon[] = [];
      if ((nodeUsage.get(ids[0]!) ?? 0) === 1) terminals.push(way.geometry[0]!);
      if ((nodeUsage.get(ids[ids.length - 1]!) ?? 0) === 1) {
        terminals.push(way.geometry[way.geometry.length - 1]!);
      }
      terminalEndpointsByWay.set(way.id, terminals);
    }
  } else {
    // Fallback for Overpass responses without `nodes`.
    const endpointDegree = new Map<string, number>();
    const keyOf = (point: LatLon): string => `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`;
    for (const way of highwayWays) {
      for (const endpoint of [way.geometry[0]!, way.geometry[way.geometry.length - 1]!]) {
        const key = keyOf(endpoint);
        endpointDegree.set(key, (endpointDegree.get(key) ?? 0) + 1);
      }
    }
    for (const way of highwayWays) {
      terminalEndpointsByWay.set(
        way.id,
        [way.geometry[0]!, way.geometry[way.geometry.length - 1]!].filter(
          (endpoint) => endpointDegree.get(keyOf(endpoint)) === 1,
        ),
      );
    }
  }

  const segments: IngestedSegment[] = [];
  for (const way of highwayWays) {
    const tags = way.tags ?? {};
    const roadClass = ROAD_CLASS_BY_HIGHWAY[tags.highway ?? ''] ?? 'other';
    const lit = normalizeLit(tags);
    const chunks = splitLine(way.geometry, opts.segmentLengthMeters);

    for (let sequence = 0; sequence < chunks.length; sequence += 1) {
      const geometry = chunks[sequence]!;
      const lengthMeters = lineLengthMeters(geometry);
      if (lengthMeters < 1) continue;

      const centroid = midpointOfLine(geometry);
      const per100m = lengthMeters / 100;

      const lamps = lampGrid
        .query(centroid, opts.lampRadiusMeters)
        .filter((lamp) => haversineMeters(centroid, lamp) <= opts.lampRadiusMeters).length;

      const pois = poiGrid
        .query(centroid, opts.poiRadiusMeters)
        .filter((poi) => haversineMeters(centroid, poi) <= opts.poiRadiusMeters).length;

      const openPois = poiGrid
        .query(centroid, opts.openPoiRadiusMeters)
        .filter((poi) => haversineMeters(centroid, poi) <= opts.openPoiRadiusMeters).length;

      const transit = transitGrid
        .query(centroid, opts.transitRadiusMeters)
        .filter((stop) => haversineMeters(centroid, stop) <= opts.transitRadiusMeters).length;

      const mainRoadDistance = nearestMainRoadMeters(centroid, mainRoadGrid, opts.maxMainRoadSearchMeters);

      const nearPark = hasParkData
        ? parkGrid
            .query(centroid, opts.parkRadiusMeters)
            .some((segment) => distancePointToSegmentMeters(centroid, segment.a, segment.b) <= opts.parkRadiusMeters)
        : null;

      const terminals = terminalEndpointsByWay.get(way.id);
      // undefined = this way had no node list, so its topology is genuinely unknown.
      const isDeadEnd =
        terminals === undefined
          ? null
          : terminals.some((endpoint) => haversineMeters(centroid, endpoint) <= opts.deadEndRadiusMeters);

      const nearestSafeSpot = hasSafeSpotData
        ? nearestPointMeters(centroid, safeSpotGrid, opts.maxSafeSpotSearchMeters)
        : null;

      segments.push({
        id: `${city.id}-w${way.id}-${sequence}`,
        city: city.id,
        osmWayId: way.id,
        sequence,
        lengthMeters: round2(lengthMeters),
        roadClass,
        lit,
        lampDensityPer100m: hasLampData ? round2(lamps / per100m) : null,
        poiDensityPer100m: usePoiFeatures ? round2(Math.min(50, pois / per100m)) : null,
        openPoiCount: usePoiFeatures ? openPois : null,
        transitStopsNearby: hasTransitData ? transit : null,
        incidents: null,
        darknessReports: 0,
        distanceToMainRoadMeters: mainRoadDistance,
        isDeadEnd,
        nearParkOrConstruction: nearPark,
        nearestSafeSpotMeters: nearestSafeSpot,
        centroid,
        geometry,
        ingestedAt,
      });
    }
  }

  const uniqueSafeSpots = [...new Map(safeSpots.map((spot) => [spot.id, spot])).values()];

  return {
    segments,
    safeSpots: uniqueSafeSpots,
    stats: {
      elements: elements.length,
      highwayWays: highwayWays.length,
      segments: segments.length,
      safeSpots: uniqueSafeSpots.length,
      lamps: lampNodes.length,
      pois: poiNodes.length,
      transitStops: transitNodes.length,
      roadKm: Math.round(roadKm * 10) / 10,
      litTaggedWays: highwayWays.filter((way) => way.tags?.lit !== undefined).length,
      poiPerRoadKm: Math.round(poiPerRoadKm * 100) / 100,
      poiCoverage,
    },
  };
}

interface StoredPoint {
  lat: number;
  lon: number;
}

function segmentsOf(coords: LatLon[]): LineSegment[] {
  const segments: LineSegment[] = [];
  for (let index = 1; index < coords.length; index += 1) {
    segments.push({ a: coords[index - 1]!, b: coords[index]! });
  }
  return segments;
}

function nearestMainRoadMeters(
  point: LatLon,
  grid: SpatialGrid<LineSegment>,
  maxSearchMeters: number,
): number | null {
  const candidates = grid.query(point, maxSearchMeters);
  if (candidates.length === 0) return null;
  let nearest = Number.POSITIVE_INFINITY;
  for (const segment of candidates) {
    const distance = distancePointToSegmentMeters(point, segment.a, segment.b);
    if (distance < nearest) nearest = distance;
  }
  return Math.round(Math.min(nearest, maxSearchMeters));
}

function nearestPointMeters(
  point: LatLon,
  grid: SpatialGrid<StoredPoint>,
  maxSearchMeters: number,
): number {
  for (const radius of [500, maxSearchMeters]) {
    const candidates = grid.query(point, radius);
    let nearest = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const distance = haversineMeters(point, candidate);
      if (distance < nearest) nearest = distance;
    }
    if (nearest !== Number.POSITIVE_INFINITY) return Math.round(Math.min(nearest, maxSearchMeters));
  }
  // Safe spots are mapped, just not near here: "at least this far" is the honest answer.
  return maxSearchMeters;
}

function normalizeLit(tags: Record<string, string>): LitTag | null {
  const value = tags.lit;
  if (value === undefined) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'yes' || normalized === 'true' || normalized === '24/7') return 'yes';
  if (normalized === 'no' || normalized === 'false') return 'no';
  return 'unknown';
}

function isPoi(tags: Record<string, string> | undefined): boolean {
  if (!tags) return false;
  if (tags.shop !== undefined) return true;
  return tags.amenity !== undefined && POI_AMENITIES.has(tags.amenity);
}

function isTransit(tags: Record<string, string> | undefined): boolean {
  if (!tags) return false;
  return (
    tags.highway === 'bus_stop' ||
    tags.public_transport === 'platform' ||
    tags.railway === 'station' ||
    tags.amenity === 'bus_station'
  );
}

function safeSpotKindFor(tags: Record<string, string> | undefined): SafeSpotKind | null {
  if (!tags) return null;
  const byAmenity = tags.amenity === undefined ? undefined : SAFE_SPOT_AMENITIES[tags.amenity];
  if (byAmenity) return byAmenity;
  if (tags.shop !== undefined && is24x7(tags)) return 'shop24x7';
  return null;
}

function is24x7(tags: Record<string, string> | undefined): boolean {
  const hours = tags?.opening_hours;
  if (!hours) return false;
  return /24\s*\/\s*7/.test(hours);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
