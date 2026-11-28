import type { Request, RequestHandler, Response } from 'express';
import type { City } from './city';
import type { LatLon } from './geo';
import { SlidingWindowRateLimiter } from './rateLimit';

export interface GeocodeResult {
  label: string;
  name: string;
  lat: number;
  lon: number;
}

export interface GeocodeDependencies {
  city: City;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  endpoint?: string;
  rateLimitPerMinute?: number;
  /** Test seam for cache/rate-limit clocks. */
  now?: () => number;
  center?: LatLon;
}

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 200;
const MIN_QUERY_LENGTH = 2;

interface PhotonFeature {
  geometry?: { coordinates?: unknown };
  properties?: Record<string, unknown>;
}

/**
 * Address/place search proxy.
 *
 * Why proxy it: the browser never talks to a third-party geocoder directly, so we
 * control the user agent, add a cache, apply a per-IP rate limit, and can swap the
 * provider later without touching the client. Search text is not logged.
 */
export function createGeocodeHandler(deps: GeocodeDependencies): RequestHandler {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const endpoint = deps.endpoint ?? process.env.PHOTON_ENDPOINT ?? 'https://photon.komoot.io/api';
  const limiter = new SlidingWindowRateLimiter(60_000, deps.rateLimitPerMinute ?? 30);
  const cache = new Map<string, { expiresAt: number; results: GeocodeResult[] }>();
  const center = deps.center ?? deps.city.center;

  return async (req: Request, res: Response) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < MIN_QUERY_LENGTH) {
      res.status(400).json({
        error: 'invalid_query',
        message: `Search needs at least ${MIN_QUERY_LENGTH} characters.`,
      });
      return;
    }

    const now = deps.now?.() ?? Date.now();
    if (!limiter.allow(req.ip ?? 'unknown', now)) {
      res.status(429).json({ error: 'rate_limited', message: 'Too many searches. Wait a moment and try again.' });
      return;
    }

    const cacheKey = query.toLowerCase();
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      res.json({ query, results: cached.results, cached: true });
      return;
    }

    try {
      const url = new URL(endpoint);
      url.searchParams.set('q', query);
      url.searchParams.set('limit', '5');
      url.searchParams.set('lat', String(center.lat));
      url.searchParams.set('lon', String(center.lon));
      url.searchParams.set('lang', 'en');

      const response = await fetchImpl(url, {
        headers: { 'user-agent': 'SafePath/0.1 (address search proxy)' },
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error(`Geocoder responded ${response.status}`);

      const payload = (await response.json()) as { features?: unknown };
      const features = Array.isArray(payload.features) ? (payload.features as PhotonFeature[]) : [];
      const results = features.map(mapFeature).filter((result): result is GeocodeResult => result !== null);

      cache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, results });
      if (cache.size > CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }

      res.json({ query, results, cached: false });
    } catch {
      // Provider details stay server-side; the client gets an actionable message.
      res.status(502).json({ error: 'geocode_failed', message: 'Address search is unavailable right now.' });
    }
  };
}

function mapFeature(feature: PhotonFeature): GeocodeResult | null {
  const coordinates = feature.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const [lon, lat] = coordinates as [number, number];
  if (typeof lon !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;

  const properties = feature.properties ?? {};
  const parts = [properties.name, properties.street, properties.city, properties.state, properties.country]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  const label = [...new Set(parts)].join(', ');
  if (label.length === 0) return null;

  return { label, name: typeof properties.name === 'string' ? properties.name : label, lat, lon };
}
