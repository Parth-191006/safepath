/**
 * SAMPLE DATA — every segment and route below is synthetic, shaped after
 * Nashik streets (College Road, Gangapur Road, old-city lanes) but not real
 * observations. The `source: 'sample'` incidents are labelled as sample so the
 * engine (and the UI) can report low confidence for them.
 *
 * Coordinate-free on purpose: scoring never needs geometry.
 */
import type { IncidentSample, RouteCandidate, SegmentFeatures } from '../src/index';

export function segment(overrides: Partial<SegmentFeatures> & { id: string }): SegmentFeatures {
  return {
    lengthMeters: 80,
    roadClass: 'residential',
    lit: 'yes',
    lampDensityPer100m: 1,
    poiDensityPer100m: 2,
    openPoiCount: 2,
    transitStopsNearby: 1,
    incidents: [],
    darknessReports: 0,
    distanceToMainRoadMeters: 0,
    isDeadEnd: false,
    nearParkOrConstruction: false,
    nearestSafeSpotMeters: 200,
    ...overrides,
  };
}

/** Well-lit main road with shops open nearby. */
export const litMainRoad: SegmentFeatures = segment({
  id: 'sample-lit-main',
  lengthMeters: 120,
  roadClass: 'primary',
  lit: 'yes',
  lampDensityPer100m: 1.4,
  poiDensityPer100m: 3.4,
  openPoiCount: 6,
  transitStopsNearby: 2,
  incidents: [{ severity: 0.2, daysAgo: 20, source: 'official' },
  ],
  nearestSafeSpotMeters: 90,
});

/** Dark dead-end lane beside a park, with a recent harassment report. */
export const darkAlley: SegmentFeatures = segment({
  id: 'sample-dark-alley',
  lengthMeters: 70,
  roadClass: 'path',
  lit: 'no',
  lampDensityPer100m: 0,
  poiDensityPer100m: 0,
  openPoiCount: 0,
  transitStopsNearby: 0,
  incidents: [{ severity: 0.8, daysAgo: 30, source: 'sample' } satisfies IncidentSample],
  darknessReports: 2,
  distanceToMainRoadMeters: 220,
  isDeadEnd: true,
  nearParkOrConstruction: true,
  nearestSafeSpotMeters: 900,
});

/** Nothing surveyed at all: every optional input is null. */
export const unsurveyedLane: SegmentFeatures = segment({
  id: 'sample-unsurveyed',
  lengthMeters: 60,
  roadClass: 'residential',
  lit: null,
  lampDensityPer100m: null,
  poiDensityPer100m: null,
  openPoiCount: null,
  transitStopsNearby: null,
  incidents: null,
  darknessReports: 0,
  distanceToMainRoadMeters: null,
  isDeadEnd: null,
  nearParkOrConstruction: null,
  nearestSafeSpotMeters: null,
});

/** SAMPLE route: fast but passes the dark lane. */
export const fastUnsafeRoute: RouteCandidate = {
  id: 'sample-route-fast',
  name: 'SAMPLE: College Road → CBS via old-city lanes',
  durationMinutes: 12,
  segments: [
    segment({ id: 'fast-1', lengthMeters: 180, roadClass: 'secondary', poiDensityPer100m: 2.6, openPoiCount: 4 }),
    segment({ ...darkAlley, id: 'fast-2', lengthMeters: 90 }),
    segment({ id: 'fast-3', lengthMeters: 120, roadClass: 'tertiary', nearestSafeSpotMeters: 300 }),
  ],
};

/** SAMPLE route: 6 minutes slower but lit and busy the whole way. */
export const safeRoute: RouteCandidate = {
  id: 'sample-route-safe',
  name: 'SAMPLE: College Road → CBS via Gangapur Road',
  durationMinutes: 18,
  segments: [
    segment({ ...litMainRoad, id: 'safe-1', lengthMeters: 260 }),
    segment({
      id: 'safe-2',
      lengthMeters: 240,
      roadClass: 'secondary',
      lit: 'yes',
      lampDensityPer100m: 1.1,
      poiDensityPer100m: 2.8,
      openPoiCount: 5,
      transitStopsNearby: 2,
      incidents: [{ severity: 0.2, daysAgo: 120, source: 'official' }],
      nearestSafeSpotMeters: 120,
    }),
    segment({
      id: 'safe-3',
      lengthMeters: 200,
      roadClass: 'tertiary',
      lit: 'yes',
      lampDensityPer100m: 0.9,
      poiDensityPer100m: 2.4,
      openPoiCount: 3,
      nearestSafeSpotMeters: 150,
    }),
  ],
};

/** SAMPLE route: middle option, mixed lighting. */
export const balancedRoute: RouteCandidate = {
  id: 'sample-route-balanced',
  name: 'SAMPLE: College Road → CBS via Sharanpur Road',
  durationMinutes: 15,
  segments: [
    segment({ id: 'bal-1', lengthMeters: 200, roadClass: 'secondary', openPoiCount: 3 }),
    segment({
      id: 'bal-2',
      lengthMeters: 160,
      roadClass: 'residential',
      lit: 'no',
      lampDensityPer100m: 0.2,
      poiDensityPer100m: 0.6,
      openPoiCount: 1,
      transitStopsNearby: 0,
      distanceToMainRoadMeters: 60,
      nearestSafeSpotMeters: 450,
    }),
    segment({ id: 'bal-3', lengthMeters: 180, roadClass: 'tertiary', nearestSafeSpotMeters: 260 }),
  ],
};
