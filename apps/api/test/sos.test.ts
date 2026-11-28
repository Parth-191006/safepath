import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import {
  buildAlertMessage,
  createNotifierFromEnv,
  SmsNotifier,
  UnconfiguredNotifier,
  type AlertNotifier,
  type OutboundAlert,
} from '../src/sos/notifier';
import { normalisePhone } from '../src/sos/router';
import { sendTwilioSms } from '../src/sos/twilio';

const city = loadCity('nashik');
const START = new Date('2026-11-13T20:30:00.000Z');

class FakeNotifier implements AlertNotifier {
  readonly channel = 'sms';
  readonly sent: OutboundAlert[] = [];

  constructor(
    private readonly behaviour: 'ok' | 'fail' | 'skipped' = 'ok',
  ) {}

  configured(): boolean {
    return this.behaviour !== 'skipped';
  }

  async send(alert: OutboundAlert) {
    this.sent.push(alert);
    if (this.behaviour === 'skipped') {
      return { channel: 'none', ok: false, detail: 'No alert channel is configured', skipped: true };
    }
    if (this.behaviour === 'fail') {
      return { channel: 'sms', ok: false, detail: 'SMS provider responded 500', skipped: false };
    }
    return { channel: 'sms', ok: true, detail: 'accepted by Twilio', skipped: false };
  }
}

let openDb: Database | null = null;

interface ApiOptions {
  notifier?: AlertNotifier;
  clock?: { current: Date };
  limits?: { sosPerHour?: number; contactsPerDevice?: number; ttlMinutes?: number };
}

async function withApi(
  options: ApiOptions,
  run: (baseUrl: string, db: Database, clock: { current: Date }) => Promise<void>,
): Promise<void> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);
  const clock = options.clock ?? { current: START };
  const app = createApp({
    db,
    city,
    now: () => clock.current,
    notifier: options.notifier ?? new FakeNotifier('ok'),
    sosLimits: options.limits,
  });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, db, clock);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    openDb = null;
  }
}

afterEach(() => {
  openDb?.close();
  openDb = null;
});

const DEVICE_A = 'device-aaaaaaaaaaaaaaaa';
const DEVICE_B = 'device-bbbbbbbbbbbbbbbb';

function headers(device: string = DEVICE_A): Record<string, string> {
  return { 'content-type': 'application/json', 'x-safepath-device': device };
}

async function addContact(baseUrl: string, name = 'Asha', phone = '+91 98765 43210', device = DEVICE_A) {
  const response = await fetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers: headers(device),
    body: JSON.stringify({ name, phone }),
  });
  return { status: response.status, body: (await response.json()) as { contact?: { id: string; phone: string } } };
}

async function sendSos(
  baseUrl: string,
  payload: unknown = { location: { lat: 19.9975, lon: 73.7898, accuracy: 25 } },
  device = DEVICE_A,
) {
  const response = await fetch(`${baseUrl}/api/sos`, {
    method: 'POST',
    headers: headers(device),
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('device identity', () => {
  it('refuses contact and SOS calls without a device token', async () => {
    await withApi({}, async (baseUrl) => {
      const contacts = await fetch(`${baseUrl}/api/contacts`);
      expect(contacts.status).toBe(401);
      expect(((await contacts.json()) as { error: string }).error).toBe('device_required');

      const sos = await fetch(`${baseUrl}/api/sos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(sos.status).toBe(401);
    });
  });

  it('rejects a token that is too short to be unguessable', async () => {
    await withApi({}, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/contacts`, { headers: headers('short') });
      expect(response.status).toBe(401);
    });
  });
});

describe('trusted contacts', () => {
  it('saves and lists a contact with a normalised phone number', async () => {
    await withApi({}, async (baseUrl) => {
      const created = await addContact(baseUrl, 'Asha', '+91 98765-43210');
      expect(created.status).toBe(201);
      expect(created.body.contact?.phone).toBe('+919876543210');

      const listed = await fetch(`${baseUrl}/api/contacts`, { headers: headers() });
      const body = (await listed.json()) as { contacts: Array<{ name: string }> };
      expect(body.contacts).toHaveLength(1);
      expect(body.contacts[0]!.name).toBe('Asha');
    });
  });

  it('rejects unusable phone numbers instead of storing them', async () => {
    await withApi({}, async (baseUrl) => {
      const result = await addContact(baseUrl, 'Asha', 'call me');
      expect(result.status).toBe(400);
      const empty = await addContact(baseUrl, '', '+919876543210');
      expect(empty.status).toBe(400);
    });
  });

  it('refuses a duplicate number and caps the list', async () => {
    await withApi({}, async (baseUrl) => {
      expect((await addContact(baseUrl, 'Asha', '+919876543210')).status).toBe(201);
      const duplicate = await addContact(baseUrl, 'Asha again', '+91 98765 43210');
      expect(duplicate.status).toBe(409);
      expect((duplicate.body as { error?: string }).error).toBe('duplicate_contact');

      for (let index = 0; index < 9; index += 1) {
        const status = (await addContact(baseUrl, `Contact ${index}`, `+9198765433${10 + index}`)).status;
        expect(status).toBe(201);
      }
      const overLimit = await addContact(baseUrl, 'One too many', '+919876543299');
      expect(overLimit.status).toBe(409);
    });
  });

  it('keeps each device’s contacts private', async () => {
    await withApi({}, async (baseUrl) => {
      const created = await addContact(baseUrl, 'Asha');
      const contactId = created.body.contact!.id;

      const otherList = await fetch(`${baseUrl}/api/contacts`, { headers: headers(DEVICE_B) });
      expect(((await otherList.json()) as { contacts: unknown[] }).contacts).toEqual([]);

      const otherDelete = await fetch(`${baseUrl}/api/contacts/${contactId}`, {
        method: 'DELETE',
        headers: headers(DEVICE_B),
      });
      expect(otherDelete.status).toBe(404);

      const ownerDelete = await fetch(`${baseUrl}/api/contacts/${contactId}`, {
        method: 'DELETE',
        headers: headers(DEVICE_A),
      });
      expect(ownerDelete.status).toBe(204);
    });
  });
});

describe('POST /api/sos', () => {
  it('refuses to send when there is nobody to alert, and creates no session', async () => {
    await withApi({}, async (baseUrl, db) => {
      const result = await sendSos(baseUrl);
      expect(result.status).toBe(409);
      expect(result.body.error).toBe('no_trusted_contacts');
      expect(String(result.body.message)).toContain('Nothing was sent');

      const count = db.prepare('SELECT COUNT(*) AS total FROM sos_sessions').get() as { total: number };
      expect(count.total).toBe(0);
    });
  });

  it('records the session but reports delivered:false when no channel is configured', async () => {
    const notifier = new UnconfiguredNotifier('SMS alerts are switched off on this server (SMS_ENABLED=false)');
    await withApi({ notifier }, async (baseUrl) => {
      await addContact(baseUrl);
      const result = await sendSos(baseUrl);

      expect(result.status).toBe(201);
      expect(result.body.delivered).toBe(false);
      const notifications = result.body.notifications as Array<{ status: string; detail: string }>;
      expect(notifications[0]!.status).toBe('skipped');
      expect(notifications[0]!.detail).toContain('SMS_ENABLED=false');

      const summary = result.body.summary as { contacts: number; delivered: number; skipped: number; channel: string };
      expect(summary).toMatchObject({ contacts: 1, delivered: 0, skipped: 1, channel: 'none' });
    });
  });

  it('reports delivered:false when the provider fails', async () => {
    await withApi({ notifier: new FakeNotifier('fail') }, async (baseUrl) => {
      await addContact(baseUrl);
      const result = await sendSos(baseUrl);
      expect(result.status).toBe(201);
      expect(result.body.delivered).toBe(false);
      const summary = result.body.summary as { delivered: number; failed: number };
      expect(summary).toMatchObject({ delivered: 0, failed: 1 });
    });
  });

  it('alerts every contact once and says so when delivery succeeds', async () => {
    const notifier = new FakeNotifier('ok');
    await withApi({ notifier }, async (baseUrl) => {
      await addContact(baseUrl, 'Asha', '+919876543210');
      await addContact(baseUrl, 'Ravi', '+919876543211');
      const result = await sendSos(baseUrl);

      expect(result.status).toBe(201);
      expect(result.body.delivered).toBe(true);
      expect(notifier.sent).toHaveLength(2);

      const text = notifier.sent[0]!.body;
      expect(text).toContain('19.99750, 73.78980');
      expect(text).toContain('openstreetmap.org');
      expect(text).toContain('112');
      expect(text).toContain('pilot');
      expect(notifier.sent[0]!.to).toBe('+919876543210');

      const session = result.body.session as { status: string; lastLat: number; expiresAt: string };
      expect(session.status).toBe('active');
      expect(session.lastLat).toBeCloseTo(19.9975, 5);
      expect(new Date(session.expiresAt).getTime() - START.getTime()).toBe(60 * 60_000);
    });
  });

  it('still alerts when the phone shared no location, and the message says so', async () => {
    const notifier = new FakeNotifier('ok');
    await withApi({ notifier }, async (baseUrl) => {
      await addContact(baseUrl);
      const result = await sendSos(baseUrl, {});
      expect(result.status).toBe(201);
      expect(result.body.delivered).toBe(true);
      expect(notifier.sent[0]!.body).toContain('Location: not available');
      const session = result.body.session as { lastLat: number | null };
      expect(session.lastLat).toBeNull();
    });
  });

  it('includes a typed note in the alert', async () => {
    const notifier = new FakeNotifier('ok');
    await withApi({ notifier }, async (baseUrl) => {
      await addContact(baseUrl);
      await sendSos(baseUrl, { note: 'Followed by two men' });
      expect(notifier.sent[0]!.body).toContain('Their note: Followed by two men');
    });
  });

  it('refuses a second active SOS and points at the running one', async () => {
    await withApi({}, async (baseUrl) => {
      await addContact(baseUrl);
      const first = await sendSos(baseUrl);
      const second = await sendSos(baseUrl);
      expect(second.status).toBe(409);
      expect(second.body.error).toBe('sos_active');
      expect((second.body.session as { id: string }).id).toBe((first.body.session as { id: string }).id);
    });
  });

  it('validates coordinates instead of storing nonsense', async () => {
    await withApi({}, async (baseUrl) => {
      await addContact(baseUrl);
      const result = await sendSos(baseUrl, { location: { lat: 999, lon: 73.7 } });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('invalid_sos');
    });
  });
});

describe('ending an SOS', () => {
  it('cancels the session, drops the coordinates and keeps the delivery record', async () => {
    await withApi({}, async (baseUrl, db) => {
      await addContact(baseUrl);
      const started = await sendSos(baseUrl);
      const sessionId = (started.body.session as { id: string }).id;

      const cancelled = await fetch(`${baseUrl}/api/sos/${sessionId}/cancel`, {
        method: 'POST',
        headers: headers(),
      });
      expect(cancelled.status).toBe(200);
      const body = (await cancelled.json()) as {
        session: { status: string; lastLat: number | null; lastLon: number | null; endedAt: string | null };
        notifications: unknown[];
      };
      expect(body.session.status).toBe('cancelled');
      expect(body.session.lastLat).toBeNull();
      expect(body.session.lastLon).toBeNull();
      expect(body.session.endedAt).not.toBeNull();
      expect(body.notifications).toHaveLength(1);

      const row = db.prepare('SELECT last_lat, last_lon FROM sos_sessions WHERE id = ?').get(sessionId) as {
        last_lat: number | null;
        last_lon: number | null;
      };
      expect(row.last_lat).toBeNull();
      expect(row.last_lon).toBeNull();
    });
  });

  it('expires a forgotten session and purges its location', async () => {
    const clock = { current: START };
    await withApi({ clock, limits: { ttlMinutes: 1 } }, async (baseUrl, db) => {
      await addContact(baseUrl);
      const started = await sendSos(baseUrl);
      const sessionId = (started.body.session as { id: string }).id;

      clock.current = new Date(START.getTime() + 2 * 60_000);
      const active = await fetch(`${baseUrl}/api/sos/active`, { headers: headers() });
      expect(((await active.json()) as { session: unknown }).session).toBeNull();

      const row = db.prepare('SELECT status, last_lat FROM sos_sessions WHERE id = ?').get(sessionId) as {
        status: string;
        last_lat: number | null;
      };
      expect(row.status).toBe('expired');
      expect(row.last_lat).toBeNull();
    });
  });

  it('does not let another device read or cancel a session', async () => {
    await withApi({}, async (baseUrl) => {
      await addContact(baseUrl);
      const started = await sendSos(baseUrl);
      const sessionId = (started.body.session as { id: string }).id;

      const otherRead = await fetch(`${baseUrl}/api/sos/${sessionId}`, { headers: headers(DEVICE_B) });
      expect(otherRead.status).toBe(404);
      const otherCancel = await fetch(`${baseUrl}/api/sos/${sessionId}/cancel`, {
        method: 'POST',
        headers: headers(DEVICE_B),
      });
      expect(otherCancel.status).toBe(404);
    });
  });

  it('rate-limits repeated SOS alerts', async () => {
    await withApi({ limits: { sosPerHour: 2 } }, async (baseUrl) => {
      await addContact(baseUrl);
      for (let index = 0; index < 2; index += 1) {
        const started = await sendSos(baseUrl);
        expect(started.status).toBe(201);
        const sessionId = (started.body.session as { id: string }).id;
        await fetch(`${baseUrl}/api/sos/${sessionId}/cancel`, { method: 'POST', headers: headers() });
      }
      const limited = await sendSos(baseUrl);
      expect(limited.status).toBe(429);
      expect(limited.body.error).toBe('sos_rate_limited');
      expect(String(limited.body.message)).toContain('112');
    });
  });
});

describe('alert text', () => {
  it('never claims to be an emergency service', () => {
    const text = buildAlertMessage({
      lat: 19.9975,
      lon: 73.7898,
      accuracyMeters: 40,
      startedAt: START,
      timeZone: city.timeZone,
      cityName: city.name,
      note: null,
    });
    expect(text).toContain('not an emergency service');
    expect(text).toContain('112');
    expect(text).toContain('±40 m');
  });
});

describe('channel selection', () => {
  it('stays unconfigured unless SMS_ENABLED is true and credentials exist', () => {
    expect(createNotifierFromEnv({}).configured()).toBe(false);
    expect(
      createNotifierFromEnv({ SMS_ENABLED: 'true', TWILIO_ACCOUNT_SID: 'AC1' }).configured(),
    ).toBe(false);
    const enabled = createNotifierFromEnv({
      SMS_ENABLED: 'true',
      TWILIO_ACCOUNT_SID: 'AC1',
      TWILIO_AUTH_TOKEN: 'token',
      TWILIO_FROM_NUMBER: '+911234567890',
    });
    expect(enabled.configured()).toBe(true);
    expect(enabled.channel).toBe('sms');
    expect(enabled).toBeInstanceOf(SmsNotifier);
  });
});

describe('Twilio client', () => {
  const config = { accountSid: 'AC123', authToken: 'secret', fromNumber: '+911234567890' };

  it('posts a form body with basic auth', async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 });
    }) as unknown as typeof fetch;

    const result = await sendTwilioSms(config, '+919876543210', 'SOS', { fetchImpl });
    expect(result).toEqual({ ok: true, detail: 'accepted by Twilio', messageSid: 'SM1' });
    expect(captured!.url).toContain('/Accounts/AC123/Messages.json');
    expect((captured!.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('AC123:secret').toString('base64')}`,
    );
    expect(String(captured!.init.body)).toContain('To=%2B919876543210');
  });

  it('maps credential and rate-limit failures without leaking details', async () => {
    const respond = (status: number) => (async () => new Response('{"message":"bad"}', { status })) as unknown as typeof fetch;

    expect(await sendTwilioSms(config, '+91987', 'x', { fetchImpl: respond(401) })).toEqual({
      ok: false,
      detail: 'SMS provider rejected the credentials',
    });
    expect((await sendTwilioSms(config, '+91987', 'x', { fetchImpl: respond(429) })).ok).toBe(false);
    expect((await sendTwilioSms(config, '+91987', 'x', { fetchImpl: respond(503) })).detail).toBe(
      'SMS provider responded 503',
    );
  });

  it('fails closed when the network call throws', async () => {
    const failing = (async () => {
      throw new Error('ECONNRESET');
    }) as unknown as typeof fetch;
    const result = await sendTwilioSms(config, '+91987', 'x', { fetchImpl: failing });
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('Could not reach the SMS provider');
  });
});

describe('normalisePhone', () => {
  it('keeps an international prefix and drops formatting', () => {
    expect(normalisePhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalisePhone('(0253) 123-4567')).toBe('02531234567');
    expect(normalisePhone('12')).toBeNull();
    expect(normalisePhone('+91 98765 43210 ext 4')).toBeNull();
  });
});
