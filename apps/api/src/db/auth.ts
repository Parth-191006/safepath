import { randomUUID } from 'node:crypto';
import type { Database } from './database';

export interface OtpRecord {
  id: string;
  identifier: string;
  codeHash: string;
  attempts: number;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface AuthSessionRecord {
  userId: string;
  expiresAt: string;
}

interface OtpRow {
  id: string;
  identifier: string;
  code_hash: string;
  attempts: number;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
}

interface SessionRow {
  user_id: string;
  expires_at: string;
}

/**
 * One-time codes and bearer sessions.
 *
 * Codes and session tokens are stored only as hashes, so a database leak does not
 * hand anyone a working login. Lookups are by hash, never by the raw value.
 */
export class SqliteAuthRepository {
  constructor(private readonly db: Database) {}

  createOtp(identifier: string, codeHash: string, now: Date, ttlMinutes: number): { id: string; expiresAt: string } {
    // Only the newest code for an identifier may be used.
    this.db
      .prepare('UPDATE otp_codes SET consumed_at = ? WHERE identifier = ? AND consumed_at IS NULL')
      .run(now.toISOString(), identifier);

    const id = `otp_${randomUUID()}`;
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
    this.db
      .prepare(
        'INSERT INTO otp_codes (id, identifier, code_hash, attempts, created_at, expires_at) VALUES (?, ?, ?, 0, ?, ?)',
      )
      .run(id, identifier, codeHash, now.toISOString(), expiresAt);
    return { id, expiresAt };
  }

  latestOtp(identifier: string): OtpRecord | null {
    const row = this.db
      .prepare('SELECT * FROM otp_codes WHERE identifier = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1')
      .get(identifier) as OtpRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      identifier: row.identifier,
      codeHash: row.code_hash,
      attempts: row.attempts,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    };
  }

  registerFailedAttempt(otpId: string): void {
    this.db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').run(otpId);
  }

  consumeOtp(otpId: string, now: Date): void {
    this.db.prepare('UPDATE otp_codes SET consumed_at = ? WHERE id = ?').run(now.toISOString(), otpId);
  }

  countOtpsSince(identifier: string, sinceIso: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM otp_codes WHERE identifier = ? AND created_at >= ?')
      .get(identifier, sinceIso) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  /** Finds or creates the account for an email or phone identifier. */
  upsertUserByIdentifier(identifier: string, now: Date): string {
    const isEmail = identifier.includes('@');
    const existing = this.db
      .prepare(`SELECT id FROM users WHERE ${isEmail ? 'email' : 'phone'} = ?`)
      .get(identifier) as { id: string } | undefined;
    if (existing) return existing.id;

    const id = `usr_${randomUUID()}`;
    this.db
      .prepare(`INSERT INTO users (id, ${isEmail ? 'email' : 'phone'}, created_at) VALUES (?, ?, ?)`)
      .run(id, identifier, now.toISOString());
    return id;
  }

  createSession(userId: string, tokenHash: string, now: Date, ttlDays: number): string {
    const expiresAt = new Date(now.getTime() + ttlDays * 86_400_000).toISOString();
    this.db
      .prepare('INSERT INTO auth_sessions (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(`ses_${randomUUID()}`, userId, tokenHash, now.toISOString(), expiresAt);
    return expiresAt;
  }

  findSession(tokenHash: string, now: Date): AuthSessionRecord | null {
    const row = this.db
      .prepare(
        'SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?',
      )
      .get(tokenHash, now.toISOString()) as SessionRow | undefined;
    return row ? { userId: row.user_id, expiresAt: row.expires_at } : null;
  }

  revokeSession(tokenHash: string, now: Date): void {
    this.db
      .prepare('UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(now.toISOString(), tokenHash);
  }

  profileForUser(userId: string): { displayName: string | null; identifier: string | null } {
    const row = this.db
      .prepare('SELECT email, phone, display_name FROM users WHERE id = ?')
      .get(userId) as { email: string | null; phone: string | null; display_name: string | null } | undefined;
    return { displayName: row?.display_name ?? null, identifier: row?.email ?? row?.phone ?? null };
  }

  setDisplayName(userId: string, displayName: string | null): void {
    this.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, userId);
  }

  identifierForUser(userId: string): string | null {
    const row = this.db
      .prepare('SELECT email, phone FROM users WHERE id = ?')
      .get(userId) as { email: string | null; phone: string | null } | undefined;
    return row?.email ?? row?.phone ?? null;
  }

  /**
   * Signing in on a device that already had pilot contacts moves them to the
   * account, so setup work is not lost when the browser is cleared. Contacts whose
   * number already exists on the account are dropped rather than duplicated.
   */
  adoptDeviceContacts(deviceHash: string, accountUserId: string): number {
    const device = this.db.prepare('SELECT id FROM users WHERE device_hash = ?').get(deviceHash) as
      | { id: string }
      | undefined;
    if (!device || device.id === accountUserId) return 0;

    const existingPhones = new Set(
      (
        this.db.prepare('SELECT phone FROM trusted_contacts WHERE user_id = ?').all(accountUserId) as unknown as Array<{
          phone: string;
        }>
      ).map((row) => row.phone),
    );

    const deviceContacts = this.db
      .prepare('SELECT id, phone FROM trusted_contacts WHERE user_id = ?')
      .all(device.id) as unknown as Array<{ id: string; phone: string }>;

    let moved = 0;
    for (const contact of deviceContacts) {
      if (existingPhones.has(contact.phone)) {
        this.db.prepare('DELETE FROM trusted_contacts WHERE id = ?').run(contact.id);
        continue;
      }
      this.db.prepare('UPDATE trusted_contacts SET user_id = ? WHERE id = ?').run(accountUserId, contact.id);
      existingPhones.add(contact.phone);
      moved += 1;
    }
    return moved;
  }
}
