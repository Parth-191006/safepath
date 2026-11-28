import type { LatLon } from '../geo';

export interface RouteRequest {
  origin: LatLon;
  destination: LatLon;
}

/**
 * A route as returned by a routing provider, before scoring.
 * `segmentIds` is filled by the local router (it already walked the graph);
 * ORS routes carry coordinates only and are mapped onto segments afterwards.
 */
export interface RawRoute {
  id: string;
  name?: string;
  durationMinutes: number;
  coordinates: LatLon[];
  segmentIds?: string[];
  /** How far the request points had to move to reach a routable street. */
  snapMeters?: { origin: number; destination: number };
}

export type RouterName = 'openrouteservice' | 'local-graph';

export class RouterError extends Error {
  constructor(
    message: string,
    readonly status: number = 502,
  ) {
    super(message);
    this.name = 'RouterError';
  }
}
