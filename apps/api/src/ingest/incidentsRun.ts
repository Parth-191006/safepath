import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadCity } from '../city';
import { migrate, openDatabase, transaction } from '../db/database';
import { SqliteIncidentRepository, type StoredIncident } from '../db/incidents';
import { loadDotEnv } from '../env';
import { REPO_ROOT, resolveDbPath } from '../paths';
import { parseIncidentFile } from './incidentFile';

/**
 * `npm run ingest:incidents -- --file=data/sample/incidents-nashik.sample.json [--city=nashik]`
 *
 * Upserts by id, so re-running is safe and different sources can coexist. The
 * sample file is synthetic and marked as such; real data uses the same format.
 */
async function main(): Promise<void> {
  loadDotEnv();

  let file = resolve(REPO_ROOT, 'data/sample/incidents-nashik.sample.json');
  let cityId = process.env.SAFEPATH_CITY ?? 'nashik';

  for (const raw of process.argv.slice(2)) {
    const [flag, value] = raw.split('=', 2);
    if (flag === '--file') {
      if (!value) throw new Error('--file needs a path');
      file = resolve(process.cwd(), value);
    } else if (flag === '--city') {
      if (!value) throw new Error('--city needs a value');
      cityId = value;
    } else {
      throw new Error(`Unknown argument "${raw}". Supported: --file= --city=`);
    }
  }

  const city = loadCity(cityId);
  const parsed = parseIncidentFile(JSON.parse(readFileSync(file, 'utf8')));

  if (parsed.city !== city.id) {
    throw new Error(`File is for city "${parsed.city}" but --city is "${city.id}". Refusing to mix cities.`);
  }

  const outside = parsed.points.filter(
    (point) =>
      point.lat < city.bbox.south ||
      point.lat > city.bbox.north ||
      point.lon < city.bbox.west ||
      point.lon > city.bbox.east,
  );
  if (outside.length > 0) {
    throw new Error(
      `${outside.length} point(s) fall outside the ${city.id} bbox (${outside.map((point) => point.id).join(', ')}). ` +
        'Fix the file or widen the city preset.',
    );
  }

  const incidents: StoredIncident[] = parsed.points.map((point) => ({
    id: point.id,
    city: city.id,
    kind: point.kind,
    severity: point.severity,
    lat: point.lat,
    lon: point.lon,
    occurredAt: point.occurredAt,
    source: point.source,
    verified: point.verified ?? false,
    note: point.note ?? null,
  }));

  const db = openDatabase(resolveDbPath());
  migrate(db);
  transaction(db, () => new SqliteIncidentRepository(db).upsertMany(incidents));
  const count = new SqliteIncidentRepository(db).count(city.id);
  db.close();

  console.log(`Imported ${incidents.length} incident(s) into ${city.id} — ${count} total.`);
  console.log(`Provenance: ${parsed.provenance}`);
  const sampleCount = incidents.filter((incident) => incident.source === 'sample').length;
  if (sampleCount > 0) {
    console.log(`! ${sampleCount} of these are SAMPLE points: synthetic, for demos and tests only.`);
  }
}

main().catch((error: unknown) => {
  console.error(`\nIncident import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
