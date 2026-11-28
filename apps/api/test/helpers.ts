import type { StoredSegment } from '../src/db/segments';

/** Synthetic segment with sensible defaults; override only what a test cares about. */
export function storedSegment(overrides: Partial<StoredSegment> & { id: string }): StoredSegment {
  return {
    city: 'nashik',
    osmWayId: 1000,
    sequence: 0,
    lengthMeters: 75,
    roadClass: 'residential',
    lit: 'yes',
    lampDensityPer100m: 1.2,
    poiDensityPer100m: 2,
    openPoiCount: 3,
    transitStopsNearby: 1,
    incidents: null,
    darknessReports: 0,
    distanceToMainRoadMeters: 10,
    isDeadEnd: false,
    nearParkOrConstruction: false,
    nearestSafeSpotMeters: 200,
    centroid: { lat: 19.9975, lon: 73.7898 },
    geometry: [
      { lat: 19.9975, lon: 73.7898 },
      { lat: 19.9982, lon: 73.7898 },
    ],
    ingestedAt: '2026-11-13T00:00:00.000Z',
    ...overrides,
  };
}
