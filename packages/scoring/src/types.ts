/**
 * Domain types for the SafePath scoring engine.
 *
 * These describe *observed features*, never derived scores: the ingestion job
 * fills them from OSM, safe-spot data, incident records and user reports, and
 * the engine turns them into scores. Keeping them separate is what lets the
 * engine stay pure and unit-testable.
 */

export type TimeOfDay = 'day' | 'evening' | 'lateNight';

export const TIME_OF_DAY_KEYS: readonly TimeOfDay[] = ['day', 'evening', 'lateNight'];

export type RoadClass =
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'residential'
  | 'livingStreet'
  | 'service'
  | 'pedestrian'
  | 'footway'
  | 'path'
  | 'other';

/** OSM `lit` tag. `unknown` means the tag exists but is not yes/no (e.g. `lit=automatic`). */
export type LitTag = 'yes' | 'no' | 'unknown';

export type IncidentSource = 'sample' | 'official' | 'crowd';

export interface IncidentSample {
  /** 0..1 — how serious the recorded incident was. */
  severity: number;
  /** How many days ago it happened. Older incidents decay; see config.incidents.halfLifeDays. */
  daysAgo: number;
  /** Where the record came from. Sample/seeded rows are labelled so confidence stays honest. */
  source: IncidentSource;
}

/**
 * One ~50–100 m stretch of road, with the raw evidence the engine scores.
 *
 * `null` always means "we have no data". An empty array means "data exists and
 * found nothing" — the difference matters for honesty and for confidence.
 */
export interface SegmentFeatures {
  id: string;
  lengthMeters: number;
  roadClass: RoadClass;
  /** OSM `lit` tag; null when the stretch was never surveyed. */
  lit: LitTag | null;
  /** Mapped street lamps per 100 m. null = unknown. */
  lampDensityPer100m: number | null;
  /** Businesses and public places per 100 m, filtered to open at the travel time when hours are known. */
  poiDensityPer100m: number | null;
  /** Absolute count of open POIs within ~150 m, used for the plain-language reason. */
  openPoiCount: number | null;
  /** Transit stops within ~200 m. null = unknown. */
  transitStopsNearby: number | null;
  /** Incidents near this stretch. null = no incident data at all; [] = data present, none recorded. */
  incidents: IncidentSample[] | null;
  /** Verified "the light here is broken" reports. 0 when none. */
  darknessReports: number;
  /** Distance to the nearest road carrying through traffic. null = unknown. */
  distanceToMainRoadMeters: number | null;
  isDeadEnd: boolean | null;
  nearParkOrConstruction: boolean | null;
  /** Distance to the nearest safe spot (police, hospital, pharmacy, petrol pump, 24x7 shop). */
  nearestSafeSpotMeters: number | null;
}

export type FactorKey = 'lighting' | 'activity' | 'footfall' | 'incidents' | 'isolation' | 'safeSpots';

/** Relative importance of each factor. Must sum to 1 within a time-of-day profile. */
export type FactorWeights = Record<FactorKey, number>;

export const FACTOR_KEYS: readonly FactorKey[] = [
  'lighting',
  'activity',
  'footfall',
  'incidents',
  'isolation',
  'safeSpots',
];

export interface FactorScore {
  factor: FactorKey;
  /** 0..100, higher = safer. */
  score: number;
  /** 0..1 — how much real data backed this score (separate from the score itself). */
  confidence: number;
  /** One short clause explaining the score, used in the UI's "why". */
  note: string;
}

export interface SegmentScore {
  segmentId: string;
  lengthMeters: number;
  score: number;
  confidence: number;
  factors: FactorScore[];
}

export interface RouteCandidate {
  id: string;
  /** Optional human label from the router, e.g. "College Road → Gangapur Road". */
  name?: string;
  /** Travel time in minutes as reported by the routing engine. */
  durationMinutes: number;
  /** Ordered segments the route passes through. */
  segments: SegmentFeatures[];
}

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface WorstSegment {
  segmentId: string;
  lengthMeters: number;
  score: number;
  reason: string;
}

/** Aggregated, human-meaningful evidence used to explain a route to the user. */
export interface RouteDrivers {
  /** Share of *surveyed* length that is lit. null when no stretch has lighting data. */
  litFraction: number | null;
  /** Share of total length that has any lighting data (lit or unlit). Drives a UI warning when low. */
  litDataCoverage: number;
  /** Total open places along the route. null when no POI data. */
  openPoiTotal: number | null;
  nearestSafeSpotMeters: number | null;
  incidentCount: number;
  worstSegment: WorstSegment;
}

export interface RouteScore {
  routeId: string;
  name?: string;
  /** Length-weighted average minus the single-worst-segment penalty, 0..100. */
  score: number;
  /** Length-weighted average before the worst-segment penalty. */
  rawScore: number;
  lowSegmentPenalty: number;
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  durationMinutes: number;
  lengthMeters: number;
  /** Minutes slower than the fastest candidate. */
  extraMinutes: number;
  /** durationMinutes / fastestDurationMinutes. */
  extraRatio: number;
  /** Points removed because the route is much longer than the fastest one. */
  detourPenalty: number;
  /** score - detourPenalty: what ranking actually uses. */
  effectiveScore: number;
  drivers: RouteDrivers;
  segmentScores: SegmentScore[];
}

/** `alternative` appears only when one route is both safest and fastest, so no slower route is mislabelled. */
export type RouteLabel = 'safest' | 'balanced' | 'fastest' | 'alternative';

export interface RankedRoute extends RouteScore {
  label: RouteLabel;
  /** Plain-language summary, e.g. "+6 min, 82% of the road is lit, 3 open shops nearby". */
  reason: string;
  /** What pulled the score down, in plain words. Never empty when confidence is low. */
  warnings: string[];
}
