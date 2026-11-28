import { loadCity } from '../city';
import { migrate, openDatabase, transaction } from '../db/database';
import { SqliteSafeSpotRepository } from '../db/safeSpots';
import { SqliteSegmentRepository } from '../db/segments';
import { loadDotEnv } from '../env';
import { overpassCacheDir, resolveDbPath } from '../paths';
import { parseBbox, type Bbox } from '../bbox';
import { buildOverpassQuery, cacheFileName, loadOverpassData } from './overpass';
import { transformOsm } from './transform';

/**
 * `npm run ingest -- --city=nashik [--refresh] [--bbox=s,w,n,e] [--max-ways=200] [--dry-run]`
 *
 * Fetches OSM once, caches it on disk, splits roads into ~75 m segments, derives
 * the safety features, and replaces the city's rows atomically.
 */

interface CliArgs {
  city: string;
  refresh: boolean;
  bbox: Bbox | null;
  maxWays: number | null;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { city: process.env.SAFEPATH_CITY ?? 'nashik', refresh: false, bbox: null, maxWays: null, dryRun: false };
  for (const raw of argv) {
    const [flag, value] = raw.split('=', 2);
    switch (flag) {
      case '--city':
        if (!value) throw new Error('--city needs a value, e.g. --city=nashik');
        args.city = value;
        break;
      case '--refresh':
        args.refresh = true;
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--bbox': {
        const parsed = value ? parseBbox(value) : null;
        if (!parsed) throw new Error('--bbox needs south,west,north,east (e.g. --bbox=19.98,73.77,20.00,73.80)');
        args.bbox = parsed;
        break;
      }
      case '--max-ways': {
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--max-ways needs a positive number');
        args.maxWays = Math.trunc(parsed);
        break;
      }
      default:
        throw new Error(`Unknown argument "${raw}". Supported: --city= --refresh --bbox= --max-ways= --dry-run`);
    }
  }
  return args;
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const city = loadCity(args.city);
  const bbox = args.bbox ?? city.bbox;
  const startedAt = Date.now();

  console.log(`SafePath ingest — ${city.name}, ${city.state} (${city.id})`);
  if (args.bbox) {
    console.log('! Partial bbox supplied — this is a smoke test, not a complete city dataset.');
  }

  const cacheFile = `${overpassCacheDir()}/${cacheFileName(city.id, bbox)}`;
  const result = await loadOverpassData(buildOverpassQuery(bbox), {
    endpoint: process.env.OVERPASS_ENDPOINT ?? 'https://overpass-api.de/api/interpreter',
    cacheFile,
    ttlDays: Number.parseInt(process.env.OVERPASS_CACHE_TTL_DAYS ?? '30', 10),
    refresh: args.refresh,
    log: (message) => console.log(`  ${message}`),
  });
  console.log(`  OSM data source: ${result.source}`);

  const selectedWays = args.maxWays
    ? result.elements.filter((element) => element.type === 'way' && element.tags?.highway).slice(0, args.maxWays)
    : null;
  const elements = selectedWays
    ? [
        ...selectedWays,
        ...result.elements.filter((element) => element.type === 'node'),
      ]
    : result.elements;

  const transformed = transformOsm(elements, city, {
    segmentLengthMeters: Number.parseInt(process.env.SEGMENT_LENGTH_METERS ?? '75', 10),
  });

  const stats = transformed.stats;
  console.log(
    `  ${stats.highwayWays} highway ways (${stats.roadKm} km) → ${stats.segments} segments; ` +
      `${stats.safeSpots} safe spots; ${stats.lamps} lamps; ${stats.pois} POIs.`,
  );
  console.log(
    `  coverage: lit tagged on ${stats.litTaggedWays}/${stats.highwayWays} ways; ` +
      `${stats.poiPerRoadKm} POIs per road-km (${stats.poiCoverage}).`,
  );
  if (stats.poiCoverage === 'too-sparse') {
    console.warn('! POI mapping is too sparse to trust local zeroes — POI features stored as unknown, not zero.');
  }
  if (stats.lamps === 0 && stats.litTaggedWays === 0) {
    console.warn('! No lamp nodes and (almost) no lit tags: lighting scores will be neutral with low confidence.');
  }

  if (transformed.stats.segments === 0) {
    console.warn('! No segments produced. Check the bbox and the Overpass response shape.');
  }

  if (args.dryRun) {
    console.log(`Dry run — nothing written. (${elapsed(startedAt)})`);
    return;
  }

  const db = openDatabase(resolveDbPath());
  migrate(db);
  transaction(db, () => {
    new SqliteSegmentRepository(db).replaceCity(city.id, transformed.segments);
    new SqliteSafeSpotRepository(db).replaceCity(city.id, transformed.safeSpots);
  });
  const stored = new SqliteSegmentRepository(db).count(city.id);
  const storedSpots = new SqliteSafeSpotRepository(db).count(city.id);
  db.close();

  console.log(`Stored ${stored} segments and ${storedSpots} safe spots for ${city.id} (${elapsed(startedAt)}).`);
  console.log('Next: npm run dev:api');
}

function elapsed(startedAt: number): string {
  return `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
}

main().catch((error: unknown) => {
  console.error(`\nIngest failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
