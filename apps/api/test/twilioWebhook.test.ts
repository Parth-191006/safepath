import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import { SqliteSosRepository } from '../src/db/sos';
import { SqliteUserRepository } from '../src/db/users';

const city = loadCity('nashik');
const START = new Date('2026-11-14T10:00:00.000Z');
const TOKEN = 'test-auth-token';
const PUBLIC_URL = 'http://localhost:4000';
const WEBHOOK_PATH = '/api/webhooks/twilio/status';

let openDb: Database | null = null;

beforeAll(() => {
  process.env.TWILIO_AUTH_TOKEN = TOKEN;
  process.env.SAFEPATH_PUBLIC_URL = PUBLIC_URL;
});

afterAll(() => {
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.SAFEPATH_PUBLIC_URL;
});

afterEach(() => {
  openDb?.close();
  openDb = null;
});

function signatureFor(params: Record<string, string>, url = `${PUBLIC_URL}${WEBHOOK_PATH}`): string {
  const payload = Object.keys(params)
    .sort()
    .reduce((accumulator, key) => accumulator + key + params[key], url);
  return createHmac('sha1', TOKEN).update(payload).digest('base64');
}

async function withWebhookApi(
  run: (baseUrl: string, db: Database, sessionId: string) => Promise<void>,
): Promise<void> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);

  const users = new SqliteUserRepository(db);
  const user = users.findOrCreateByDeviceHash('a'.repeat(64), START);
  const sos = new SqliteSosRepository(db);
  const session = sos.create({
    userId: user.id,
    startedAt: START,
    expiresAt: new Date(START.getTime() + 60 * 60_000),
    lat: 19.9975,
    lon: 73.7898,
  });
  sos.recordNotifications(
    session.id,
    [
      {
        contactId: null,
        contactName: 'Asha',
        contactPhone: '+919876543210',
        channel: 'sms',
        status: 'sent',
        detail: null,
        twilioSid: 'SM123',
      },
    ],
    START,
  );

  const app = createApp({ db, city });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, db, session.id);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    openDb = null;
  }
}

function notificationRow(db: Database): { status: string; detail: string | null } {
  return db.prepare('SELECT status, detail FROM sos_notifications WHERE twilio_sid = ?').get('SM123') as {
    status: string;
    detail: string | null;
  };
}

async function postStatus(
  baseUrl: string,
  params: Record<string, string>,
  options: { signature?: string } = {},
) {
  return fetch(`${baseUrl}${WEBHOOK_PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': options.signature ?? signatureFor(params),
    },
    body: new URLSearchParams(params).toString(),
  });
}

describe('Twilio delivery callback', () => {
  it('marks a confirmed message as delivered by the carrier', async () => {
    await withWebhookApi(async (baseUrl, db) => {
      const response = await postStatus(baseUrl, { MessageSid: 'SM123', MessageStatus: 'delivered' });
      expect(response.status).toBe(204);
      expect(notificationRow(db)).toEqual({ status: 'sent', detail: 'delivered by carrier' });
    });
  });

  it('flips an undelivered message to failed so the UI can tell the truth', async () => {
    await withWebhookApi(async (baseUrl, db) => {
      const response = await postStatus(baseUrl, { MessageSid: 'SM123', MessageStatus: 'undelivered' });
      expect(response.status).toBe(204);
      const row = notificationRow(db);
      expect(row.status).toBe('failed');
      expect(row.detail).toContain('undelivered');
    });
  });

  it('ignores intermediate statuses', async () => {
    await withWebhookApi(async (baseUrl, db) => {
      expect((await postStatus(baseUrl, { MessageSid: 'SM123', MessageStatus: 'queued' })).status).toBe(204);
      expect(notificationRow(db)).toEqual({ status: 'sent', detail: null });
    });
  });

  it('rejects a forged callback', async () => {
    await withWebhookApi(async (baseUrl, db) => {
      const response = await postStatus(
        baseUrl,
        { MessageSid: 'SM123', MessageStatus: 'delivered' },
        { signature: 'not-a-real-signature' },
      );
      expect(response.status).toBe(403);
      expect(notificationRow(db)).toEqual({ status: 'sent', detail: null });
    });
  });

  it('refuses everything when no auth token is configured', async () => {
    await withWebhookApi(async (baseUrl) => {
      delete process.env.TWILIO_AUTH_TOKEN;
      try {
        const response = await postStatus(baseUrl, { MessageSid: 'SM123', MessageStatus: 'delivered' });
        expect(response.status).toBe(503);
      } finally {
        process.env.TWILIO_AUTH_TOKEN = TOKEN;
      }
    });
  });

  it('acknowledges an unknown message id without creating anything', async () => {
    await withWebhookApi(async (baseUrl, db) => {
      const response = await postStatus(baseUrl, { MessageSid: 'SM999', MessageStatus: 'delivered' });
      expect(response.status).toBe(204);
      const count = db.prepare('SELECT COUNT(*) AS total FROM sos_notifications').get() as { total: number };
      expect(count.total).toBe(1);
    });
  });
});
