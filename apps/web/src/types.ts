export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type RouteLabel = 'safest' | 'balanced' | 'fastest' | 'alternative';
export type TimeOfDay = 'day' | 'evening' | 'lateNight';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Place extends LatLon {
  label: string;
}

export interface SegmentFactor {
  factor: string;
  score: number;
  confidence: number;
  note: string;
}

export interface RouteSegment {
  id: string;
  score: number;
  confidence: number;
  lengthMeters: number;
  factors: SegmentFactor[];
}

export interface RouteDrivers {
  litFraction: number | null;
  litDataCoverage: number;
  openPoiTotal: number | null;
  nearestSafeSpotMeters: number | null;
  incidentCount: number;
  worstSegment: { segmentId: string; lengthMeters: number; score: number; reason: string };
}

export interface RouteResult {
  label: RouteLabel;
  routeId: string;
  name?: string;
  score: number;
  effectiveScore: number;
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  durationMinutes: number;
  extraMinutes: number;
  lengthMeters: number;
  detourPenalty: number;
  lowSegmentPenalty: number;
  reason: string;
  warnings: string[];
  drivers: RouteDrivers;
  geometry: { type: 'LineString'; coordinates: number[][] };
  segments: RouteSegment[];
}

export interface RoutesResponse {
  city: string;
  cityName: string;
  timeZone: string;
  timeOfDay: TimeOfDay;
  at: string;
  router: 'openrouteservice' | 'local-graph';
  profile: string;
  disclaimer: string;
  notes: string[];
  routes: RouteResult[];
}

export interface GeocodeResult extends LatLon {
  label: string;
  name: string;
}
