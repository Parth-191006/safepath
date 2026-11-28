import type { ConfidenceLevel, GeocodeResult, LatLon, RouteLabel, RoutesResponse, TimeOfDay } from './types';

export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RouteRequestBody {
  origin: LatLon;
  destination: LatLon;
  at?: string;
}

export async function requestRoutes(body: RouteRequestBody, signal?: AbortSignal): Promise<RoutesResponse> {
  const response = await fetch(`${API_BASE}/api/routes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
    const fallback = `Could not load routes (${response.status}).`;
    throw new ApiError(payload?.message ?? fallback, response.status);
  }

  return (await response.json()) as RoutesResponse;
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<GeocodeResult[]> {
  const url = new URL(`${API_BASE}/api/geocode`, window.location.origin);
  url.searchParams.set('q', query);
  const response = await fetch(url.toString(), { signal });
  if (!response.ok) return [];
  const payload = (await response.json()) as { results?: GeocodeResult[] };
  return Array.isArray(payload.results) ? payload.results : [];
}

export const LABEL_COLORS: Record<RouteLabel, string> = {
  safest: '#15803d',
  balanced: '#b45309',
  fastest: '#1d4ed8',
  alternative: '#6b7280',
};

export const LABEL_TEXT: Record<RouteLabel, string> = {
  safest: 'Safest',
  balanced: 'Balanced',
  fastest: 'Fastest',
  alternative: 'Alternative',
};

export const CONFIDENCE_TEXT: Record<ConfidenceLevel, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export const TIME_OF_DAY_TEXT: Record<TimeOfDay, string> = {
  day: 'Daytime',
  evening: 'Evening',
  lateNight: 'Late night',
};
