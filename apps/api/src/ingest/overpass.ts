import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Bbox } from '../bbox';
import { bboxToString } from '../bbox';
import type { OverpassElement } from './transform';

/**
 * Overpass client with an on-disk cache.
 *
 * Never call this per request: the cache is why a map pan cannot trigger an
 * Overpass query. TTL defaults to 30 days; `--refresh` forces a re-fetch, and a
 * stale cache is used (loudly) if Overpass is unreachable.
 */
export const OVERPASS_USER_AGENT = 'SafePath/0.1 (safety route pilot; data ingestion)';

export function buildOverpassQuery(bbox: Bbox): string {
  const bb = bboxToString(bbox);
  return `[out:json][timeout:300];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian|footway|path|steps)$"](${bb});
  node["highway"="lamp"](${bb});
  node["shop"](${bb});
  node["amenity"~"^(restaurant|cafe|bank|atm|marketplace|place_of_worship|community_centre|pharmacy|fuel|police|hospital|bus_station|taxi|bus_stop)$"](${bb});
  node["highway"="bus_stop"](${bb});
  node["public_transport"="platform"](${bb});
  node["railway"="station"](${bb});
  way["amenity"~"^(police|hospital|pharmacy|fuel)$"](${bb});
  way["leisure"="park"](${bb});
  way["landuse"="construction"](${bb});
);
out body geom;`;
}

export function cacheFileName(cityId: string, bbox: Bbox): string {
  const digest = createHash('sha1').update(bboxToString(bbox)).digest('hex').slice(0, 8);
  return `${cityId}-${digest}.json`;
}

export type OverpassSource = 'cache' | 'stale-cache' | 'network';

export interface OverpassFetchOptions {
  endpoint: string;
  cacheFile: string;
  ttlDays: number;
  refresh: boolean;
  retries?: number;
  log?: (message: string) => void;
}

export interface OverpassResult {
  elements: OverpassElement[];
  source: OverpassSource;
  fetchedAt: string;
}

interface CachePayload {
  fetchedAt: string;
  elements: OverpassElement[];
}

export async function loadOverpassData(query: string, options: OverpassFetchOptions): Promise<OverpassResult> {
  const log = options.log ?? (() => undefined);
  const cached = readCache(options.cacheFile);

  if (cached && !options.refresh && isFresh(options.cacheFile, options.ttlDays)) {
    log(`Using cached OSM data (${cached.elements.length} elements, fetched ${cached.fetchedAt}); pass --refresh to re-fetch.`);
    return { elements: cached.elements, source: 'cache', fetchedAt: cached.fetchedAt };
  }

  const attempts = options.retries ?? 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      log(`Fetching OSM data from Overpass (attempt ${attempt}/${attempts})…`);
      const elements = await fetchOnce(query, options.endpoint);
      mkdirSync(dirname(options.cacheFile), { recursive: true });
      const fetchedAt = new Date().toISOString();
      writeFileSync(options.cacheFile, JSON.stringify({ fetchedAt, elements } satisfies CachePayload));
      return { elements, source: 'network', fetchedAt };
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const waitMs = 5000 * attempt;
        log(`Overpass request failed (${describe(error)}); retrying in ${waitMs / 1000}s…`);
        await sleep(waitMs);
      }
    }
  }

  if (cached) {
    log(`Overpass unavailable (${describe(lastError)}). Falling back to stale cache from ${cached.fetchedAt}.`);
    return { elements: cached.elements, source: 'stale-cache', fetchedAt: cached.fetchedAt };
  }

  throw new Error(
    `Could not fetch OSM data from Overpass (${describe(lastError)}) and no cached copy exists at ${options.cacheFile}. ` +
      'Retry later, or point OVERPASS_ENDPOINT at another Overpass instance.',
  );
}

async function fetchOnce(query: string, endpoint: string): Promise<OverpassElement[]> {
  const url = new URL(endpoint);
  url.searchParams.set('data', query);

  const response = await fetch(url, {
    headers: { 'user-agent': OVERPASS_USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new Error(`Overpass responded ${response.status} ${response.statusText}`);
  }

  const payload = (await response.json()) as { elements?: unknown };
  if (!Array.isArray(payload.elements)) {
    throw new Error('Overpass response did not contain an elements array');
  }
  return payload.elements as OverpassElement[];
}

function readCache(cacheFile: string): CachePayload | null {
  if (!existsSync(cacheFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8')) as CachePayload;
    if (!Array.isArray(parsed.elements)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isFresh(cacheFile: string, ttlDays: number): boolean {
  const ageMs = Date.now() - statSync(cacheFile).mtimeMs;
  return ageMs <= ttlDays * 86_400_000;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
