import { distancePointToSegmentMeters, type LatLon } from '../geo';
import type { CityNetwork } from './network';

/**
 * Map a provider's route geometry onto our scored segments: each coordinate picks
 * the nearest segment, consecutive duplicates collapse.
 *
 * A coordinate that is further than `maxSnapMeters` from any segment is skipped —
 * that is how a route leaving the ingested city area shows up as missing coverage
 * rather than being silently stretched onto the nearest street.
 */
export function mapGeometryToSegments(
  network: CityNetwork,
  coordinates: LatLon[],
  maxSnapMeters = 50,
): string[] {
  const segmentIds: string[] = [];

  for (const point of coordinates) {
    let bestId: string | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const segment of network.segmentGrid.query(point, maxSnapMeters)) {
      for (let index = 1; index < segment.geometry.length; index += 1) {
        const distance = distancePointToSegmentMeters(point, segment.geometry[index - 1]!, segment.geometry[index]!);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestId = segment.id;
        }
      }
    }

    if (bestId === null || bestDistance > maxSnapMeters) continue;
    if (segmentIds[segmentIds.length - 1] !== bestId) segmentIds.push(bestId);
  }

  return segmentIds;
}
