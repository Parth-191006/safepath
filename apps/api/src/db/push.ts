import { randomUUID } from 'node:crypto';
import type { Database } from './database';

export interface StoredSubscription {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface NewSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface SubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export class SqlitePushRepository {
  constructor(private readonly db: Database) {}

  /** One row per browser endpoint; re-subscribing rotates the keys in place. */
  save(userId: string, subscription: NewSubscription, now: Date): void {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET
           user_id = excluded.user_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth`,
      )
      .run(`psub_${randomUUID()}`, userId, subscription.endpoint, subscription.p256dh, subscription.auth, now.toISOString());
  }

  remove(userId: string, endpoint: string): boolean {
    const result = this.db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .run(userId, endpoint);
    return Number(result.changes) > 0;
  }

  listForUser(userId: string): StoredSubscription[] {
    const rows = this.db
      .prepare('SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
      .all(userId) as unknown as SubscriptionRow[];
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
    }));
  }

  markSuccess(endpoint: string, now: Date): void {
    this.db
      .prepare('UPDATE push_subscriptions SET last_success_at = ?, failures = 0 WHERE endpoint = ?')
      .run(now.toISOString(), endpoint);
  }

  /** Called on failure; a gone endpoint (404/410) is deleted by the caller. */
  markFailure(endpoint: string): void {
    this.db.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?').run(endpoint);
  }

  deleteByEndpoint(endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }
}
