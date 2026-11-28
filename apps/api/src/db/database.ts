import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureAccountIdentity, ensureDeviceIdentity, ensureNotificationSid } from './migrations';
import { SCHEMA_STATEMENTS } from './schema';

/**
 * We use Node's built-in SQLite (node:sqlite) instead of better-sqlite3: no
 * native compile step, which matters on Windows and in CI. Requires Node >=22.5.
 * Node prints an ExperimentalWarning for this module; it is expected.
 */
export type Database = DatabaseSync;

export function openDatabase(filePath: string): Database {
  if (filePath !== ':memory:') {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA foreign_keys = ON');
  if (filePath !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  return db;
}

/** Synchronous transaction helper. Not nestable: call it once per unit of work. */
export function transaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function migrate(db: Database): void {
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  // Idempotent upgrades for databases created before device users and accounts.
  ensureDeviceIdentity(db);
  ensureAccountIdentity(db);
  ensureNotificationSid(db);
}
