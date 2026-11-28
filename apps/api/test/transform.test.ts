import { describe, expect, it } from 'vitest';
import { loadCity } from '../src/city';
import { lineLengthMeters } from '../src/geo';
import { transformOsm, type OverpassElement } from '../src/ingest/transform';

/**
 * SAMPLE OSM payload: a lit primary road connected at both ends, a dead-end path
 * next to a park and a police post, lamps, two shops and one bus stop.
 * Synthetic — shaped like Nashik, not real data.
 */
const city = loadCity('nashik');

const sampleElements: OverpassElement[] = [
  {
    type: 'way',
    id: 1,
    tags: { highway: 'primary', lit: 'yes', name: 'SAMPLE College Road' },
    nodes: [100, 101, 102],
    geometry: [
      { lat: 19.9975, lon: 73.789 },
      { lat: 19.9975, lon: 73.7905 },
      { lat: 19.9975, lon: 73.792 },
    ],
  },
  // Connectors sharing way 1's endpoint nodes, so way 1 is not a dead end.
  {
    type: 'way',
    id: 2,
    tags: { highway: 'secondary', lit: 'automatic' },
    nodes: [200, 100],
    geometry: [
      { lat: 19.9975, lon: 73.788 },
      { lat: 19.9975, lon: 73.789 },
    ],
  },
  {
    type: 'way',
    id: 3,
    tags: { highway: 'secondary' },
    nodes: [102, 300],
    geometry: [
      { lat: 19.9975, lon: 73.792 },
      { lat: 19.9975, lon: 73.793 },
    ],
  },
  // Branch joining the MIDDLE of way 1 (node 101). Its far end (node 700) is a stub.
  {
    type: 'way',
    id: 5,
    tags: { highway: 'residential' },
    nodes: [700, 101],
    geometry: [
      { lat: 19.999, lon: 73.7905 },
      { lat: 19.9975, lon: 73.7905 },
    ],
  },
  // Dead-end footpath next to the park.
  {
    type: 'way',
    id: 4,
    tags: { highway: 'path' },
    nodes: [400, 401],
    geometry: [
      { lat: 20.001, lon: 73.795 },
      { lat: 20.001, lon: 73.7956 },
    ],
  },
  { type: 'node', id: 10, lat: 19.9975, lon: 73.7892, tags: { highway: 'lamp' } },
  { type: 'node', id: 11, lat: 19.9975, lon: 73.7899, tags: { highway: 'lamp' } },
  { type: 'node', id: 12, lat: 19.9975, lon: 73.7912, tags: { highway: 'lamp' } },
  { type: 'node', id: 20, lat: 19.9976, lon: 73.7893, tags: { shop: 'convenience' } },
  { type: 'node', id: 21, lat: 19.9974, lon: 73.79, tags: { amenity: 'cafe' } },
  { type: 'node', id: 30, lat: 19.9976, lon: 73.791, tags: { highway: 'bus_stop' } },
  { type: 'node', id: 40, lat: 20.0012, lon: 73.7952, tags: { amenity: 'police', name: 'SAMPLE Police Chowki' } },
  {
    type: 'way',
    id: 50,
    tags: { leisure: 'park' },
    geometry: [
      { lat: 20.00125, lon: 73.795 },
      { lat: 20.00125, lon: 73.7956 },
      { lat: 20.0016, lon: 73.7956 },
    ],
  },
  // Ignored: not a highway.
  { type: 'way', id: 60, tags: { building: 'yes' }, geometry: [{ lat: 20, lon: 73.8 }, { lat: 20.0001, lon: 73.8001 }] },
];

const result = transformOsm(sampleElements, city);
const byWay = (wayId: number) => result.segments.filter((segment) => segment.osmWayId === wayId);

describe('transformOsm', () => {
  it('ignores non-highway ways and keeps all road classes', () => {
    expect(result.segments.length).toBeGreaterThan(0);
    expect(result.segments.every((segment) => segment.osmWayId !== 60)).toBe(true);
    expect(byWay(1).every((segment) => segment.roadClass === 'primary')).toBe(true);
    expect(byWay(4).every((segment) => segment.roadClass === 'path')).toBe(true);
  });

  it('splits long ways into ~75 m segments without losing length', () => {
    const wayLength = lineLengthMeters(sampleElements[0]!.geometry!);
    const chunks = byWay(1);
    expect(chunks.length).toBe(Math.ceil(wayLength / 75));
    for (const chunk of chunks) expect(chunk.lengthMeters).toBeLessThanOrEqual(75.5);
    const total = chunks.reduce((sum, chunk) => sum + chunk.lengthMeters, 0);
    expect(total).toBeCloseTo(wayLength, 0);
  });

  it('maps the lit tag, including the not-yes/no case', () => {
    expect(byWay(1).every((segment) => segment.lit === 'yes')).toBe(true);
    expect(byWay(4).every((segment) => segment.lit === null)).toBe(true);
    expect(byWay(2).every((segment) => segment.lit === 'unknown')).toBe(true);
  });

  it('derives lamp density, POI density, POI count and transit stops', () => {
    const nearLamps = byWay(1).some((segment) => (segment.lampDensityPer100m ?? 0) > 0);
    const nearShops = byWay(1).some((segment) => (segment.openPoiCount ?? 0) > 0);
    const nearTransit = byWay(1).some((segment) => (segment.transitStopsNearby ?? 0) > 0);
    expect(nearLamps).toBe(true);
    expect(nearShops).toBe(true);
    expect(nearTransit).toBe(true);
  });

  it('flags the footpath as a dead end but not the connected road', () => {
    expect(byWay(4).every((segment) => segment.isDeadEnd === true)).toBe(true);
    expect(byWay(1).every((segment) => segment.isDeadEnd === false)).toBe(true);
  });

  it('uses node connectivity: a branch joining mid-way is not a dead end at that junction', () => {
    const branch = byWay(5);
    expect(branch.length).toBeGreaterThan(1);
    // Sequence 0 is the free end (node 700); the last chunk meets way 1 at node 101.
    expect(branch[0]!.isDeadEnd).toBe(true);
    expect(branch[branch.length - 1]!.isDeadEnd).toBe(false);
  });

  it('detects the park and the nearest safe spot', () => {
    const path = byWay(4)[0]!;
    expect(path.nearParkOrConstruction).toBe(true);
    expect(path.nearestSafeSpotMeters).not.toBeNull();
    expect(path.nearestSafeSpotMeters!).toBeLessThan(100);
    expect(byWay(1)[0]!.nearestSafeSpotMeters!).toBeGreaterThan(100);
  });

  it('measures distance to a main road', () => {
    expect(byWay(1).every((segment) => segment.distanceToMainRoadMeters === 0)).toBe(true);
    expect(byWay(4)[0]!.distanceToMainRoadMeters!).toBeGreaterThan(0);
  });

  it('collects safe spots with kind, name and source', () => {
    expect(result.safeSpots).toHaveLength(1);
    expect(result.safeSpots[0]).toMatchObject({
      kind: 'police',
      name: 'SAMPLE Police Chowki',
      source: 'osm',
      city: 'nashik',
    });
  });

  it('produces stable, unique, city-scoped ids', () => {
    const ids = result.segments.map((segment) => segment.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith('nashik-w'))).toBe(true);
    const second = transformOsm(sampleElements, city);
    expect(second.segments.map((segment) => segment.id)).toEqual(ids);
  });

  it('reports ingestion stats and coverage', () => {
    expect(result.stats.highwayWays).toBe(5);
    expect(result.stats.lamps).toBe(3);
    // Shop + cafe + the police post (police stations are public places too).
    expect(result.stats.pois).toBe(3);
    expect(result.stats.transitStops).toBe(1);
    expect(result.stats.segments).toBe(result.segments.length);
    expect(result.stats.poiCoverage).toBe('ok');
    expect(result.stats.litTaggedWays).toBe(2); // way 1 (yes) and way 2 (automatic)
  });

  it('treats sparse POI mapping as unknown instead of "no shops here"', () => {
    const sparse: OverpassElement[] = [
      {
        type: 'way',
        id: 900,
        tags: { highway: 'primary' },
        nodes: [9000, 9001],
        geometry: [
          { lat: 19.95, lon: 73.79 },
          { lat: 19.99, lon: 73.79 },
        ],
      },
      { type: 'node', id: 9010, lat: 19.97, lon: 73.7901, tags: { shop: 'convenience' } },
    ];
    const result = transformOsm(sparse, city);
    expect(result.stats.poiCoverage).toBe('too-sparse');
    expect(result.stats.segments).toBeGreaterThan(10);
    expect(result.segments.every((segment) => segment.poiDensityPer100m === null)).toBe(true);
    expect(result.segments.every((segment) => segment.openPoiCount === null)).toBe(true);
  });

  it('returns empty results (not an error) for an empty response', () => {
    const empty = transformOsm([], city);
    expect(empty.segments).toEqual([]);
    expect(empty.safeSpots).toEqual([]);
    expect(empty.stats.segments).toBe(0);
  });
});
