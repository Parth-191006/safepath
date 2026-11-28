import { describe, expect, it } from 'vitest';
import { loadCity } from '../src/city';
import { lineLengthMeters, type LatLon } from '../src/geo';
import { planLocalRoutes, shortestPath, WALKING_SPEED_MPS } from '../src/routing/localGraph';
import { buildCityNetwork, nodeKeyOf, type CityNetwork } from '../src/routing/network';
import type { StoredSegment } from '../src/db/segments';
import { storedSegment } from './helpers';

const city = loadCity('nashik');

// A small rectangle plus a diagonal: n1—n2—n3—n4—n1, with n1—n3 diagonally.
const n1: LatLon = { lat: 19.999, lon: 73.789 };
const n2: LatLon = { lat: 19.999, lon: 73.79 };
const n3: LatLon = { lat: 19.9996, lon: 73.79 };
const n4: LatLon = { lat: 19.9996, lon: 73.789 };

function edge(id: string, geometry: LatLon[]): StoredSegment {
  return storedSegment({
    id,
    geometry,
    centroid: { lat: (geometry[0]!.lat + geometry[geometry.length - 1]!.lat) / 2, lon: (geometry[0]!.lon + geometry[geometry.length - 1]!.lon) / 2 },
    lengthMeters: lineLengthMeters(geometry),
  });
}

const rectangle: StoredSegment[] = [
  edge('s-n1n2', [n1, n2]),
  edge('s-n2n3', [n2, n3]),
  edge('s-n3n4', [n3, n4]),
  edge('s-n4n1', [n4, n1]),
  edge('s-n1n3', [n1, n3]),
];

function networkWith(segments: StoredSegment[]): CityNetwork {
  return buildCityNetwork(city, segments, [], null);
}

describe('buildCityNetwork', () => {
  it('builds a bidirectional graph from segment geometry', () => {
    const network = networkWith(rectangle);
    const key = nodeKeyOf(n1);
    const edges = network.graph.adjacency.get(key) ?? [];
    expect(edges.map((edgeItem) => edgeItem.segmentId).sort()).toEqual(['s-n1n2', 's-n1n3', 's-n4n1']);
    expect(network.graph.nodes.size).toBe(4);
  });

  it('skips degenerate segments', () => {
    const degenerate = storedSegment({ id: 'zero', geometry: [n1, n1], lengthMeters: 0 });
    const network = networkWith([degenerate, ...rectangle]);
    expect(network.byId.has('zero')).toBe(true);
    expect(network.graph.adjacency.size).toBe(4);
  });
});

describe('shortestPath', () => {
  it('finds the diagonal as the shortest way across', () => {
    const network = networkWith(rectangle);
    const path = shortestPath(network, nodeKeyOf(n1), nodeKeyOf(n3));
    expect(path).toEqual(['s-n1n3']);
  });

  it('returns null when the destination is unreachable', () => {
    const island = edge('s-island', [
      { lat: 19.998, lon: 73.7895 },
      { lat: 19.998, lon: 73.7897 },
    ]);
    const network = networkWith([...rectangle, island]);
    const path = shortestPath(network, nodeKeyOf(n1), nodeKeyOf({ lat: 19.998, lon: 73.7897 }));
    expect(path).toBeNull();
  });

  it('re-routes when a segment is penalised', () => {
    const network = networkWith(rectangle);
    const path = shortestPath(network, nodeKeyOf(n1), nodeKeyOf(n3), (segmentId) =>
      segmentId === 's-n1n3' ? 6 : 1,
    );
    expect(path).not.toBeNull();
    expect(path).not.toContain('s-n1n3');
    expect(path!.length).toBe(2);
  });
});

describe('planLocalRoutes', () => {
  it('returns three distinct routes, shortest first', () => {
    const network = networkWith(rectangle);
    const routes = planLocalRoutes(network, n1, n3, 50);
    expect(routes).toHaveLength(3);

    const signatures = routes.map((route) => (route.segmentIds ?? []).join('>'));
    expect(new Set(signatures).size).toBe(3);
    expect(routes[0]!.segmentIds).toEqual(['s-n1n3']);

    const lengths = routes.map((route) => route.durationMinutes);
    expect(lengths[0]).toBeLessThan(lengths[1]!);
  });

  it('derives duration from length at the documented walking speed', () => {
    const network = networkWith(rectangle);
    const [first] = planLocalRoutes(network, n1, n3, 50);
    const expected = (lineLengthMeters([n1, n3]) / WALKING_SPEED_MPS / 60) * 10 / 10;
    expect(first!.durationMinutes).toBeCloseTo(expected, 0);
  });

  it('produces a contiguous polyline', () => {
    const network = networkWith(rectangle);
    const [first] = planLocalRoutes(network, n1, n3, 50);
    expect(first!.coordinates[0]).toEqual(n1);
    expect(first!.coordinates[first!.coordinates.length - 1]).toEqual(n3);
  });

  it('returns nothing when the points snap to the same node or the graph is empty', () => {
    const network = networkWith(rectangle);
    expect(planLocalRoutes(network, n1, { lat: 19.9990001, lon: 73.7890001 }, 50)).toEqual([]);
    expect(planLocalRoutes(networkWith([]), n1, n3, 50)).toEqual([]);
  });

  it('returns nothing when the points are too far from any mapped road', () => {
    const network = networkWith(rectangle);
    const farAway = { lat: 20.05, lon: 73.86 };
    expect(planLocalRoutes(network, farAway, n3, 50)).toEqual([]);
  });

  it('stitches ways whose endpoints are within 15 m (missing OSM junctions)', () => {
    const a1 = { lat: 19.997, lon: 73.789 };
    const a2 = { lat: 19.9976, lon: 73.789 };
    const b1 = { lat: 19.99768, lon: 73.789 }; // ~9 m from a2, different coordinate
    const b2 = { lat: 19.9982, lon: 73.789 };

    const network = networkWith([edge('s-a', [a1, a2]), edge('s-b', [b1, b2])]);
    const routes = planLocalRoutes(network, a1, b2, 40);

    expect(routes).toHaveLength(1);
    expect(routes[0]!.segmentIds).toEqual(['s-a', 's-b']);
  });

  it('snaps to a connected street instead of a nearby disconnected stub', () => {
    const stubFrom = { lat: 19.999, lon: 73.78925 }; // ~26 m from n1, beyond the stitch radius
    const stubTo = { lat: 19.9993, lon: 73.78925 };
    const network = networkWith([...rectangle, edge('s-stub', [stubFrom, stubTo])]);

    // Origin is 3 m from the stub but 25 m from the routable rectangle.
    const routes = planLocalRoutes(network, { lat: 19.999, lon: 73.78922 }, n3, 40);

    expect(routes.length).toBeGreaterThan(0);
    expect(routes[0]!.snapMeters!.origin).toBeGreaterThan(20);
    expect(routes[0]!.segmentIds).not.toContain('s-stub');
  });

  it('is deterministic', () => {
    const network = networkWith(rectangle);
    expect(JSON.stringify(planLocalRoutes(network, n1, n3, 50))).toBe(
      JSON.stringify(planLocalRoutes(network, n1, n3, 50)),
    );
  });
});
