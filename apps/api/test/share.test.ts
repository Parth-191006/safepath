import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import type { AlertNotifier, OutboundAlert } from '../src/sos/notifier';

const city = loadCity('nashik');
const START = new Date('2026-11-14T09:00:00.000Z');
const DEVICE = 'device-share-aaaaaaaaaaaa';

class EchoNotifier implements AlertNotifier {
  readonly channel = 'sms';
  readonly sent: OutboundAlert[] = [];

  configured(): boolean {
    return true;
  }

  async send(alert: OutboundAlert) {
    this.sent.push(alert);
    return { channel: 'sms', ok: true, detail: 'accepted', skipped: false };
  }
}

let openDb: Database | null = null;

async function withApi(
  run: (baseUrl: string, clock: { current: Date }, notifier: EchoNotifier) => Promise<void>,
): Promise<void> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);
  const clock = { current: START };
  const notifier = new EchoNotifier();
  const app = createApp({ db, city, now: () => clock.current, notifier });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, clock, notifier);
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

const headers = { 'content-type': 'application/json', 'x-safepath-device': DEVICE };

async function startSos(baseUrl: string) {
  await fetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Asha', phone: '+919876543210' }),
  });
  const response = await fetch(`${baseUrl}/api/sos`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ location: { lat: 19.9975, lon: 73.7898, accuracy: 20 } }),
  });
  return (await response.json()) as {
    session: { id: string };
    shareToken: string;
    sharePath: string;
    shareUrl: string;
  };
}

async function readShare(baseUrl: string, token: string) {
  const response = await fetch(`${baseUrl}/api/share/${token}`);
  return {
    status: response.status,
    body: (await response.json()) as {
      active?: boolean;
      status?: string;
      location?: { lat: number; lon: number } | null;
      expiresAt?: string;
      error?: string;
    },
  };
}

describe('SOS share link', () => {
  it('exposes an active SOS to anyone holding the token, with no personal data', async () => {
    await withApi(async (baseUrl) => {
      const started = await startSos(baseUrl);
      expect(started.shareToken).toMatch(/^[a-f0-9]{48}$/);
      expect(started.sharePath).toBe(`/share/${started.shareToken}`);
      expect(started.shareUrl).toContain(started.sharePath);

      const share = await readShare(baseUrl, started.shareToken);
      expect(share.status).toBe(200);
      expect(share.body.active).toBe(true);
      expect(share.body.status).toBe('active');
      expect(share.body.location).toEqual({ lat: 19.9975, lon: 73.7898 });

      // No contacts, phone numbers, or account ids in the public payload.
      const serialised = JSON.stringify(share.body);
      expect(serialised).not.toContain('Asha');
      expect(serialised).not.toContain('9876543210');
      expect(serialised).not.toContain('usr_');
    });
  });

  it('puts the share link in the message sent to contacts', async () => {
    await withApi(async (baseUrl, _clock, notifier) => {
      const started = await startSos(baseUrl);
      expect(notifier.sent[0]!.body).toContain(started.shareUrl);
      expect(notifier.sent[0]!.body).toContain('Live location');
    });
  });

  it('shows a newer position after an update, throttled to one every five seconds', async () => {
    await withApi(async (baseUrl, clock) => {
      const started = await startSos(baseUrl);

      const tooSoon = await fetch(`${baseUrl}/api/sos/${started.session.id}/location`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ lat: 20.0, lon: 73.79 }),
      });
      expect(tooSoon.status).toBe(429);
      expect(((await tooSoon.json()) as { error: string }).error).toBe('update_throttled');

      clock.current = new Date(START.getTime() + 6000);
      const accepted = await fetch(`${baseUrl}/api/sos/${started.session.id}/location`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ lat: 20.0, lon: 73.79 }),
      });
      expect(accepted.status).toBe(200);

      const share = await readShare(baseUrl, started.shareToken);
      expect(share.body.location).toEqual({ lat: 20, lon: 73.79 });
    });
  });

  it('stops sharing the location the moment the SOS is cancelled', async () => {
    await withApi(async (baseUrl) => {
      const started = await startSos(baseUrl);
      const cancelled = await fetch(`${baseUrl}/api/sos/${started.session.id}/cancel`, {
        method: 'POST',
        headers,
      });
      expect(cancelled.status).toBe(200);

      const share = await readShare(baseUrl, started.shareToken);
      expect(share.status).toBe(200);
      expect(share.body.active).toBe(false);
      expect(share.body.status).toBe('cancelled');
      expect(share.body.location).toBeNull();
    });
  });

  it('rejects updates once the SOS has ended', async () => {
    await withApi(async (baseUrl, clock) => {
      const started = await startSos(baseUrl);
      await fetch(`${baseUrl}/api/sos/${started.session.id}/cancel`, { method: 'POST', headers });
      clock.current = new Date(START.getTime() + 60_000);

      const response = await fetch(`${baseUrl}/api/sos/${started.session.id}/location`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ lat: 20.0, lon: 73.79 }),
      });
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toBe('sos_not_active');
    });
  });

  it('returns 404 for unknown or malformed tokens', async () => {
    await withApi(async (baseUrl) => {
      expect((await readShare(baseUrl, 'a'.repeat(48))).status).toBe(404);
      expect((await readShare(baseUrl, 'nope')).status).toBe(404);
    });
  });
});
