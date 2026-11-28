#!/usr/bin/env node
/**
 * Applies db/migrations/*.sql, in name order, to the Prisma Postgres database in
 * DATABASE_URL. That connection string is a secret, so it is never accepted as an
 * argument — pass it at run time:
 *
 *   node --env-file=.env scripts/db-migrate.mjs
 *
 * Every migration is create-if-not-exists only: re-running is a no-op, and nothing
 * here drops, truncates or resets data.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');

const url = (process.env.DATABASE_URL ?? '').trim();
if (url.length === 0) {
  console.error('DATABASE_URL is not set. Run: node --env-file=.env scripts/db-migrate.mjs');
  process.exit(1);
}

const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith('.sql')).sort();
if (files.length === 0) {
  console.error(`No migrations found in ${MIGRATIONS_DIR}`);
  process.exit(1);
}

// max: 1 keeps the migration on a single connection; a new database may need a
// few seconds before it accepts the first one.
const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 30_000 });

try {
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    await pool.query(sql);
    console.log(`applied ${file}`);
  }
  console.log(`Postgres schema up to date (${files.length} migration${files.length === 1 ? '' : 's'}).`);
} catch (error) {
  console.error('migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}