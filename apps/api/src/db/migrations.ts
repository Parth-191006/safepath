import type { Database } from './database';

interface TableColumn {
  name: string;
}

const USERS_WITH_DEVICE = `CREATE TABLE users_next (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT,
  password_hash TEXT,
  device_hash TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (email IS NOT NULL OR device_hash IS NOT NULL)
)`;

const USERS_WITH_ACCOUNTS = `CREATE TABLE users_next (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  phone TEXT UNIQUE,
  display_name TEXT,
  password_hash TEXT,
  device_hash TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (email IS NOT NULL OR phone IS NOT NULL OR device_hash IS NOT NULL)
)`;

function columnsOf(db: Database, table: string): TableColumn[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as TableColumn[];
}

/**
 * Phase 1 shipped `users.email NOT NULL`, which cannot hold a device-only pilot
 * user. SQLite cannot drop a NOT NULL constraint in place, so the table is rebuilt
 * once. Every step here is idempotent: `migrate()` runs on every boot.
 */
export function ensureDeviceIdentity(db: Database): void {
  const columns = columnsOf(db, 'users');
  if (columns.some((column) => column.name === 'device_hash')) return;
  rebuildUsers(db, USERS_WITH_DEVICE, ['id', 'email', 'display_name', 'password_hash', 'created_at']);
}

/**
 * Accounts add `users.phone`, which also relaxes the check constraint to allow a
 * phone-only user. Same rebuild trick, guarded by the missing column.
 */
export function ensureAccountIdentity(db: Database): void {
  const columns = columnsOf(db, 'users');
  if (columns.some((column) => column.name === 'phone')) return;
  const copy = columns.some((column) => column.name === 'device_hash')
    ? ['id', 'email', 'display_name', 'password_hash', 'device_hash', 'created_at']
    : ['id', 'email', 'display_name', 'password_hash', 'created_at'];
  rebuildUsers(db, USERS_WITH_ACCOUNTS, copy);
}

/** Delivery-callback correlation: one provider message id per notification row. */
export function ensureNotificationSid(db: Database): void {
  const columns = columnsOf(db, 'sos_notifications');
  if (columns.length === 0) return;
  if (columns.some((column) => column.name === 'twilio_sid')) return;
  db.exec('ALTER TABLE sos_notifications ADD COLUMN twilio_sid TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sos_notifications_sid ON sos_notifications(twilio_sid)');
}

function rebuildUsers(db: Database, createSql: string, copyColumns: string[]): void {
  // Foreign keys are switched off outside the transaction, because rebuilding the
  // parent table would otherwise abort on existing child rows.
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(createSql);
    const list = copyColumns.join(', ');
    db.exec(`INSERT INTO users_next (${list}) SELECT ${list} FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_next RENAME TO users');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
