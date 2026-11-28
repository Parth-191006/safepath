import { haversineMeters, type LatLon } from '../geo';
import type { CityNetwork } from './network';

export interface SnapCandidate {
  key: string;
  distanceMeters: number;
  /** Canonical node key doubles as the connected-component id. */
  component: string;
  componentSize: number;
}

/** Graph nodes near a point, nearest first. */
export function snapCandidates(
  network: CityNetwork,
  point: LatLon,
  maxMeters: number,
  limit = 40,
): SnapCandidate[] {
  const candidates: SnapCandidate[] = [];

  for (const key of network.graph.nodeGrid.query(point, maxMeters)) {
    const node = network.graph.nodes.get(key);
    if (!node) continue;
    const distanceMeters = haversineMeters(point, node);
    if (distanceMeters > maxMeters) continue;
    const component = network.graph.componentOf.get(key) ?? key;
    candidates.push({
      key,
      distanceMeters,
      component,
      componentSize: network.graph.componentSize.get(component) ?? 1,
    });
  }

  candidates.sort((a, b) => a.distanceMeters - b.distanceMeters || a.key.localeCompare(b.key));
  return candidates.slice(0, limit);
}

/**
 * Pick the closest origin/destination pair that shares a connected component.
 *
 * The nearest node to a user is often a stub on a disconnected way, so using it
 * would report "no route" next to a perfectly usable street 30 m away.
 */
export function pickReachablePair(
  origins: SnapCandidate[],
  destinations: SnapCandidate[],
): { origin: SnapCandidate; destination: SnapCandidate } | null {
  let best: { origin: SnapCandidate; destination: SnapCandidate } | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const origin of origins) {
    for (const destination of destinations) {
      if (origin.component !== destination.component) continue;
      const score = origin.distanceMeters + destination.distanceMeters;
      if (score < bestScore) {
        bestScore = score;
        best = { origin, destination };
      }
    }
  }

  return best;
}
