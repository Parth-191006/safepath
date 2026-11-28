import { Pool } from 'pg';

/**
 * Postgres access for the one feature that lives in Prisma Postgres: crowdsourced
 * reports. Everything else (segments, safe spots, incidents, SOS) stays in SQLite,
 * so `pg` is imported here and nowhere else.
 *
 * One pool per process. `tsx watch` re-evaluates modules on every save while the
 * process keeps running, so the pool hangs off `globalThis` in development; without
 * that a reload would leak a pool and its sockets each time.
 */
interface PoolHolder {
  safepathReportsPool?: Pool;
}

const holder = globalThis as unknown as PoolHolder;

/** The connection string is a secret: it is read from the environment, never written in code. */
export function postgresUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = (env.DATABASE_URL ?? '').trim();
  return value.length > 0 ? value : null;
}

/** False means reports cannot be stored, and the routes say so instead of pretending. */
export function isPostgresConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return postgresUrl(env) !== null;
}

export function getReportsPool(): Pool | null {
  const connectionString = postgresUrl();
  if (connectionString === null) return null;

  if (!holder.safepathReportsPool) {
    const pool = new Pool({
      // Filled from process.env.DATABASE_URL by postgresUrl above: a secret, so it
      // lives in .env and never as a literal in this file.
      connectionString,
      // A pilot database is a small instance; a handful of sockets is plenty.
      max: 5,
      // A brand-new Prisma Postgres database can refuse connections for a few
      // seconds after creation, so the timeout is generous but not unbounded.
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
    });
    // An idle client dropping is the server's business, not a reason to crash.
    pool.on('error', (error) => console.error('[pg] idle client error', error));
    holder.safepathReportsPool = pool;
  }
  return holder.safepathReportsPool;
}

/** Used by scripts and shutdown paths so a finished process does not linger. */
export async function closeReportsPool(): Promise<void> {
  const pool = holder.safepathReportsPool;
  if (!pool) return;
  holder.safepathReportsPool = undefined;
  await pool.end();
}