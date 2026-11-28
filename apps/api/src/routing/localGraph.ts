import { haversineMeters, type LatLon } from '../geo';
import { pickReachablePair, snapCandidates, type SnapCandidate } from './nearest';
import type { CityNetwork } from './network';
import type { RawRoute } from './types';

/** 4.5 km/h — a deliberate, documented walking-speed assumption for duration. */
export const WALKING_SPEED_MPS = 1.25;

/** How much an already-used street costs on the next alternative. */
const ALTERNATIVE_PENALTY = 6;

interface HeapItem {
  cost: number;
  node: string;
}

class MinHeap {
  private readonly items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.items[parent]!.cost <= this.items[index]!.cost) break;
      [this.items[parent], this.items[index]] = [this.items[index]!, this.items[parent]!];
      index = parent;
    }
  }

  pop(): HeapItem | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (!top) return undefined;
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < this.items.length && this.items[left]!.cost < this.items[smallest]!.cost) smallest = left;
        if (right < this.items.length && this.items[right]!.cost < this.items[smallest]!.cost) smallest = right;
        if (smallest === index) break;
        [this.items[smallest], this.items[index]] = [this.items[index]!, this.items[smallest]!];
        index = smallest;
      }
    }
    return top;
  }
}

/** One shortest path over the road graph, returned as an ordered segment-id list. */
export function shortestPath(
  network: CityNetwork,
  start: string,
  end: string,
  penalty: (segmentId: string) => number = () => 1,
): string[] | null {
  if (start === end) return [];

  const distance = new Map<string, number>([[start, 0]]);
  const previous = new Map<string, { node: string; segmentId: string }>();
  const settled = new Set<string>();
  const heap = new MinHeap();
  heap.push({ cost: 0, node: start });

  while (heap.size > 0) {
    const current = heap.pop()!;
    if (settled.has(current.node)) continue;
    settled.add(current.node);
    if (current.node === end) break;

    for (const edge of network.graph.adjacency.get(current.node) ?? []) {
      if (settled.has(edge.to)) continue;
      const cost = current.cost + edge.lengthMeters * penalty(edge.segmentId);
      const known = distance.get(edge.to);
      if (known !== undefined && known <= cost) continue;
      distance.set(edge.to, cost);
      previous.set(edge.to, { node: current.node, segmentId: edge.segmentId });
      heap.push({ cost, node: edge.to });
    }
  }

  const segmentIds: string[] = [];
  let cursor = end;
  while (cursor !== start) {
    const step = previous.get(cursor);
    if (!step) return null;
    segmentIds.unshift(step.segmentId);
    cursor = step.node;
  }
  return segmentIds;
}

/**
 * Up to three routes between two points: the shortest, then two alternatives made
 * by making already-used streets expensive. Deterministic — same inputs, same
 * routes, same order.
 *
 * These are *distance* shortest paths with no turn restrictions or footpath
 * preferences; the safety ranking, not the routing, is the product.
 */
export function planLocalRoutes(
  network: CityNetwork,
  origin: LatLon,
  destination: LatLon,
  maxSnapMeters: number = 600,
): RawRoute[] {
  if (haversineMeters(origin, destination) < 1) return [];
  if (network.graph.adjacency.size === 0) return [];

  // Try the requested radius, then widen once: sparse OSM coverage often puts the
  // nearest *connected* street further away than the nearest stub.
  let pair: { origin: SnapCandidate; destination: SnapCandidate } | null = null;
  for (const radius of [maxSnapMeters, maxSnapMeters * 2]) {
    pair = pickReachablePair(
      snapCandidates(network, origin, radius),
      snapCandidates(network, destination, radius),
    );
    if (pair) break;
  }
  if (!pair || pair.origin.key === pair.destination.key) return [];

  const penalties = new Map<string, number>();
  const routes: RawRoute[] = [];
  const seen = new Set<string>();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const segmentIds = shortestPath(network, pair.origin.key, pair.destination.key, (segmentId) => penalties.get(segmentId) ?? 1);
    if (!segmentIds || segmentIds.length === 0) break;

    const signature = segmentIds.join('>');
    if (seen.has(signature)) break;
    seen.add(signature);

    routes.push(
      buildRoute(network, segmentIds, attempt, {
        origin: Math.round(pair.origin.distanceMeters),
        destination: Math.round(pair.destination.distanceMeters),
      }),
    );
    for (const segmentId of segmentIds) {
      penalties.set(segmentId, (penalties.get(segmentId) ?? 1) * ALTERNATIVE_PENALTY);
    }
  }

  return routes;
}

function buildRoute(
  network: CityNetwork,
  segmentIds: string[],
  index: number,
  snapMeters: { origin: number; destination: number },
): RawRoute {
  const coordinates: LatLon[] = [];
  let lengthMeters = 0;

  for (const segmentId of segmentIds) {
    const segment = network.byId.get(segmentId);
    if (!segment) continue;
    lengthMeters += segment.lengthMeters;
    for (const point of segment.geometry) {
      const last = coordinates[coordinates.length - 1];
      if (last && last.lat === point.lat && last.lon === point.lon) continue;
      coordinates.push(point);
    }
  }

  return {
    id: `local-${index + 1}`,
    name: index === 0 ? 'Shortest walking route' : `Alternative ${index + 1}`,
    durationMinutes: Math.round((lengthMeters / WALKING_SPEED_MPS / 60) * 10) / 10,
    coordinates,
    segmentIds,
    snapMeters,
  };
}
