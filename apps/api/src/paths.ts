import { resolve } from 'node:path';

/** Repo root, derived from this file's location (apps/api/src → ../../..). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/** SQLite file. Override with SAFEPATH_DB_PATH; relative values resolve from the working directory. */
export function resolveDbPath(): string {
  const configured = process.env.SAFEPATH_DB_PATH;
  return configured ? resolve(process.cwd(), configured) : resolve(REPO_ROOT, 'data/safepath.sqlite');
}

/** Overpass responses are cached on disk so we never hit the API per request. */
export function overpassCacheDir(): string {
  const configured = process.env.OVERPASS_CACHE_DIR;
  return configured ? resolve(process.cwd(), configured) : resolve(REPO_ROOT, 'data/cache/overpass');
}
