import { randomBytes, randomUUID } from 'node:crypto';
import type { Database } from './database';

export type SosStatus = 'active' | 'cancelled' | 'expired';

export interface SosSession {
  id: string;
  userId: string;
  token: string;
  status: SosStatus;
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  lastLat: number | null;
  lastLon: number | null;
  lastFixAt: string | null;
}

export interface NewSosSession {
  userId: string;
  startedAt: Date;
  expiresAt: Date;
  lat: number | null;
  lon: number | null;
  accuracyMeters?: number | null;
}

export interface SosNotification {
  contactId: string | null;
  contactName: string;
  contactPhone: string;
  channel: string;
  status: 'sent' | 'failed' | 'skipped';
  detail: string | null;
  /** Provider message id, when the channel returns one. */
  twilioSid?: string | null;
}

interface SessionRow {
  id: string;
  user_id: string;
  token: string;
  status: string;
  started_at: string;
  expires_at: string;
  ended_at: string | null;
  last_lat: number | null;
  last_lon: number | null;
  last_fix_at: string | null;
}

interface NotificationRow {
  contact_id: string | null;
  contact_name: string;
  contact_phone: string;
  channel: string;
  status: string;
  detail: string | null;
}

export interface SosAck {
  contactName: string;
  at: string;
}

export class SqliteSosRepository {
  constructor(private readonly db: Database) {}

  findById(id: string): SosSession | null {
    const row = this.db.prepare('SELECT * FROM sos_sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /** "I have seen this." Idempotent: one row per linked contact per SOS. */
  addAck(sosId: string, userId: string, contactName: string, now: Date): boolean {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO sos_acks (id, sos_id, user_id, contact_name, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(`ack_${randomUUID()}`, sosId, userId, contactName, now.toISOString());
    return Number(result.changes) > 0;
  }

  listAcks(sosId: string): SosAck[] {
    const rows = this.db
      .prepare('SELECT contact_name, created_at FROM sos_acks WHERE sos_id = ? ORDER BY created_at')
      .all(sosId) as unknown as Array<{ contact_name: string; created_at: string }>;
    return rows.map((row) => ({ contactName: row.contact_name, at: row.created_at }));
  }

  hasAck(sosId: string, userId: string): boolean {
    const row = this.db.prepare('SELECT 1 AS hit FROM sos_acks WHERE sos_id = ? AND user_id = ?').get(sosId, userId) as
      | { hit: number }
      | undefined;
    return Boolean(row);
  }

  create(input: NewSosSession): SosSession {
    const session: SosSession = {
      id: `sos_${randomUUID()}`,
      userId: input.userId,
      token: randomBytes(24).toString('hex'),
      status: 'active',
      startedAt: input.startedAt.toISOString(),
      expiresAt: input.expiresAt.toISOString(),
      endedAt: null,
      lastLat: input.lat,
      lastLon: input.lon,
      lastFixAt: input.lat !== null && input.lon !== null ? input.startedAt.toISOString() : null,
    };
    this.db
      .prepare(
        `INSERT INTO sos_sessions (id, user_id, token, status, started_at, expires_at, last_lat, last_lon, last_fix_at)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.userId,
        session.token,
        session.startedAt,
        session.expiresAt,
        session.lastLat,
        session.lastLon,
        session.lastFixAt,
      );
    return session;
  }

  findForUser(userId: string, id: string): SosSession | null {
    const row = this.db.prepare('SELECT * FROM sos_sessions WHERE id = ? AND user_id = ?').get(id, userId) as
      | SessionRow
      | undefined;
    return row ? toSession(row) : null;
  }

  /** Public share lookup by opaque token; no user id is exposed. */
  findByToken(token: string): SosSession | null {
    const row = this.db.prepare('SELECT * FROM sos_sessions WHERE token = ?').get(token) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  findActive(userId: string): SosSession | null {
    const row = this.db
      .prepare("SELECT * FROM sos_sessions WHERE user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1")
      .get(userId) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /** Ends a session and drops the coordinates: an ended SOS must not keep a location trail. */
  end(userId: string, id: string, status: Exclude<SosStatus, 'active'>, endedAt: string): SosSession | null {
    this.db
      .prepare(
        `UPDATE sos_sessions SET status = ?, ended_at = ?, last_lat = NULL, last_lon = NULL
         WHERE id = ? AND user_id = ? AND status = 'active'`,
      )
      .run(status, endedAt, id, userId);
    return this.findForUser(userId, id);
  }

  /** Records a newer position for a running SOS. Returns false when it is not active. */
  touchLocation(userId: string, id: string, lat: number, lon: number, at: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE sos_sessions SET last_lat = ?, last_lon = ?, last_fix_at = ?
         WHERE id = ? AND user_id = ? AND status = 'active'`,
      )
      .run(lat, lon, at, id, userId);
    return Number(result.changes) > 0;
  }

  /** Expiry sweep: called on every SOS read so a forgotten session stops being "active". */
  expireDue(nowIso: string): number {
    const result = this.db
      .prepare(
        `UPDATE sos_sessions SET status = 'expired', ended_at = expires_at, last_lat = NULL, last_lon = NULL
         WHERE status = 'active' AND expires_at <= ?`,
      )
      .run(nowIso);
    return Number(result.changes);
  }

  countStartedSince(userId: string, sinceIso: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM sos_sessions WHERE user_id = ? AND started_at >= ?')
      .get(userId, sinceIso) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  recordNotifications(sosId: string, notifications: SosNotification[], now: Date): void {
    const insert = this.db.prepare(
      `INSERT INTO sos_notifications (id, sos_id, contact_id, contact_name, contact_phone, channel, status, detail, twilio_sid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const notification of notifications) {
      insert.run(
        `ntf_${randomUUID()}`,
        sosId,
        notification.contactId,
        notification.contactName,
        notification.contactPhone,
        notification.channel,
        notification.status,
        notification.detail,
        notification.twilioSid ?? null,
        now.toISOString(),
      );
    }
  }

  /**
   * Applies a carrier callback to the delivery record. `delivered` keeps the row
   * as "sent" (it was accepted and then confirmed); a failure flips it to "failed".
   * Intermediate statuses (queued, sending) change nothing.
   */
  applyDeliveryStatus(messageSid: string, carrierStatus: string): number {
    if (carrierStatus === 'delivered') {
      const result = this.db
        .prepare("UPDATE sos_notifications SET detail = 'delivered by carrier' WHERE twilio_sid = ? AND status = 'sent'")
        .run(messageSid);
      return Number(result.changes);
    }
    if (carrierStatus === 'failed' || carrierStatus === 'undelivered') {
      const result = this.db
        .prepare("UPDATE sos_notifications SET status = 'failed', detail = ? WHERE twilio_sid = ?")
        .run(`carrier reported ${carrierStatus}`, messageSid);
      return Number(result.changes);
    }
    return 0;
  }

  listNotifications(sosId: string): SosNotification[] {
    const rows = this.db
      .prepare(
        'SELECT contact_id, contact_name, contact_phone, channel, status, detail FROM sos_notifications WHERE sos_id = ? ORDER BY created_at',
      )
      .all(sosId) as unknown as NotificationRow[];
    return rows.map((row) => ({
      contactId: row.contact_id,
      contactName: row.contact_name,
      contactPhone: row.contact_phone,
      channel: row.channel,
      status: row.status as SosNotification['status'],
      detail: row.detail,
    }));
  }
}

function toSession(row: SessionRow): SosSession {
  return {
    id: row.id,
    userId: row.user_id,
    token: row.token,
    status: row.status as SosStatus,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
    lastLat: row.last_lat,
    lastLon: row.last_lon,
    lastFixAt: row.last_fix_at,
  };
}
