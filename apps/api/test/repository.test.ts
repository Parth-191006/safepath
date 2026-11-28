import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, openDatabase, type Database } from '../src/db/database';
import { SqliteIncidentRepository } from '../src/db/incidents';
import { SqliteSafeSpotRepository } from '../src/db/safeSpots';
import { SqliteSegmentRepository, toSegmentFeatures } from '../src/db/segments';
import { storedSegment } from './helpers';

let db: Database;
let segments: SqliteSegmentRepository;
let safeSpots: SqliteSafeSpotRepository;
let incidents: SqliteIncidentRepository;

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  migrate(db); // idempotent: boot-time migration must be safe to re-run
  segments = new SqliteSegmentRepository(db);
  safeSpots = new SqliteSafeSpotRepository(db);
  incidents = new SqliteIncidentRepository(db);
});

describe('segment repository', () => {
  it('stores and counts segments for a city', () => {
    segments.replaceCity('nashik', [
      storedSegment({ id: 'a' }),
      storedSegment({ id: 'b', lit: 'no', isDeadEnd: true }),
    ]);
    expect(segments.count('nashik')).toBe(2);
    expect(segments.count('pune')).toBe(0);
  });

  it('replaces a city atomically instead of duplicating on re-ingest', () => {
    segments.replaceCity('nashik', [storedSegment({ id: 'a' }), storedSegment({ id: 'b' })]);
    segments.replaceCity('nashik', [storedSegment({ id: 'c' })]);
    expect(segments.count('nashik')).toBe(1);
    expect(segments.listInBbox('nashik', { south: 19.9, west: 73.7, north: 20.1, east: 73.9 }, 10)[0]!.id).toBe('c');
  });

  it('round-trips every feature, including nulls', () => {
    segments.replaceCity('nashik', [
      storedSegment({
        id: 'round-trip',
        lit: null,
        lampDensityPer100m: null,
        poiDensityPer100m: null,
        openPoiCount: null,
        transitStopsNearby: null,
        distanceToMainRoadMeters: null,
        isDeadEnd: null,
        nearParkOrConstruction: null,
        nearestSafeSpotMeters: null,
      }),
    ]);

    const [row] = segments.listInBbox('nashik', { south: 19.99, west: 73.78, north: 20.0, east: 73.8 }, 10);
    expect(row).toBeDefined();
    expect(row!.lit).toBeNull();
    expect(row!.isDeadEnd).toBeNull();
    expect(row!.nearParkOrConstruction).toBeNull();
    expect(row!.geometry.length).toBeGreaterThanOrEqual(2);

    const features = toSegmentFeatures(row!);
    expect(features).toMatchObject({
      id: 'round-trip',
      roadClass: 'residential',
      incidents: null,
      darknessReports: 0,
      isDeadEnd: null,
    });
  });

  it('filters by bbox', () => {
    segments.replaceCity('nashik', [
      storedSegment({ id: 'inside', centroid: { lat: 19.9975, lon: 73.7898 } }),
      storedSegment({ id: 'outside', centroid: { lat: 20.05, lon: 73.86 } }),
    ]);
    const rows = segments.listInBbox('nashik', { south: 19.99, west: 73.78, north: 20.0, east: 73.8 }, 50);
    expect(rows.map((row) => row.id)).toEqual(['inside']);
  });

  it('reports the latest ingest timestamp', () => {
    segments.replaceCity('nashik', [storedSegment({ id: 'a', ingestedAt: '2026-11-13T10:00:00.000Z' })]);
    expect(segments.latestIngest('nashik')).toBe('2026-11-13T10:00:00.000Z');
  });
});

describe('safe spot repository', () => {
  it('stores spots and finds the nearest within range', () => {
    safeSpots.replaceCity('nashik', [
      {
        id: 'osm-n1',
        city: 'nashik',
        kind: 'police',
        name: 'SAMPLE Police Chowki',
        lat: 20.0,
        lon: 73.8,
        is24x7: true,
        openingHours: '24/7',
        source: 'osm',
      },
      {
        id: 'osm-n2',
        city: 'nashik',
        kind: 'pharmacy',
        name: null,
        lat: 20.01,
        lon: 73.81,
        is24x7: false,
        openingHours: null,
        source: 'osm',
      },
    ]);

    expect(safeSpots.count('nashik')).toBe(2);
    const nearest = safeSpots.nearest('nashik', { lat: 20.0005, lon: 73.8005 }, 1000);
    expect(nearest?.spot.id).toBe('osm-n1');
    expect(nearest?.distanceMeters).toBeLessThan(100);
    expect(safeSpots.nearest('nashik', { lat: 19.5, lon: 73.5 }, 1000)).toBeNull();
  });
});

describe('incident repository', () => {
  const baseIncident = {
    city: 'nashik',
    kind: 'harassment',
    severity: 0.6,
    lat: 19.9975,
    lon: 73.7898,
    source: 'sample' as const,
    verified: false,
    note: 'SAMPLE',
  };

  it('upserts by id rather than duplicating', () => {
    incidents.upsertMany([
      { ...baseIncident, id: 'inc-1', occurredAt: '2026-11-01T00:00:00.000Z' },
    ]);
    incidents.upsertMany([
      { ...baseIncident, id: 'inc-1', occurredAt: '2026-11-01T00:00:00.000Z', severity: 0.9 },
    ]);
    expect(incidents.count('nashik')).toBe(1);
    const [found] = incidents.findWithin('nashik', { lat: 19.9975, lon: 73.7898 }, 300, new Date('2026-11-11T00:00:00.000Z'));
    expect(found?.severity).toBe(0.9);
  });

  it('computes daysAgo from the supplied clock, not wall time', () => {
    incidents.upsertMany([{ ...baseIncident, id: 'inc-2', occurredAt: '2026-11-01T00:00:00.000Z' }]);
    const [found] = incidents.findWithin('nashik', { lat: 19.9975, lon: 73.7898 }, 300, new Date('2026-11-11T00:00:00.000Z'));
    expect(found?.daysAgo).toBe(10);
    expect(found?.source).toBe('sample');
  });

  it('excludes incidents outside the radius', () => {
    incidents.upsertMany([{ ...baseIncident, id: 'inc-3', lat: 20.01, lon: 73.81, occurredAt: '2026-11-01T00:00:00.000Z' }]);
    expect(incidents.findWithin('nashik', { lat: 19.9975, lon: 73.7898 }, 300, new Date('2026-11-11T00:00:00.000Z'))).toEqual([]);
  });

  it('reports the newest incident date', () => {
    incidents.upsertMany([
      { ...baseIncident, id: 'inc-4', occurredAt: '2026-09-01T00:00:00.000Z' },
      { ...baseIncident, id: 'inc-5', occurredAt: '2026-10-05T00:00:00.000Z' },
    ]);
    expect(incidents.latestOccurredAt('nashik')).toBe('2026-10-05T00:00:00.000Z');
  });
});
