import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import type { AlertNotifier, OutboundAlert } from '../src/sos/notifier';
import type { PushMessage, PushSender } from '../src/sos/push';
import type { StoredSubscription } from '../src/db/push';

const city = loadCity('nashik');

/** SMS is off: `delivered` must then depend only on the push channel. */
const skippedNotifier: AlertNotifier = {
  channel: 'sms',
  configured: () => false,
  async send(_alert: OutboundAlert) {
    return { channel: 'sms', ok: false, detail: 'SMS alerts are switched off', skipped: true };
  },
};

class FakePush implements PushSender {
  readonly sent: Array<{ endpoint: string; message: PushMessage }> = [];
  constructor(private readonly available = true) {}

  configured(): boolean {
    return this.available;
  }

  async send(subscription: StoredSubscription, message: PushMessage) {
    this.sent.push({ endpoint: subscription.endpoint, message });
    return { ok: true, detail: 'accepted by the push service' };
  }
}

let openDb: Database | null = null;

afterEach(() => {
  openDb?.close();
  openDb = null;
});

interface Harness {
  base: string;
  db: Database;
  push: FakePush;
}

async function harness(push = new FakePush()): Promise<Harness> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);
  const app = createApp({
    db,
    city,
    notifier: skippedNotifier,
    pushSender: push,
    vapidPublicKey: 'test-public-key',
    exposeCode: true,
    authPepper: 'pepper-for-tests-only-1234',
  });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  return { base, db, push };
}

async function call(base: string, path: string, init: RequestInit & { token?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function signIn(base: string, phone: string): Promise<string> {
  const requested = await call(base, '/api/auth/request-code', {
    method: 'POST',
    body: JSON.stringify({ identifier: phone }),
  });
  expect(requested.status).toBe(202);
  const verified = await call(base, '/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ identifier: phone, code: requested.body.devCode }),
  });
  expect(verified.status).toBe(200);
  return verified.body.token as string;
}

async function subscribe(base: string, token: string, endpoint = 'https://push.example.com/device-1'): Promise<void> {
  const response = await call(base, '/api/push/subscribe', {
    method: 'POST',
    token,
    body: JSON.stringify({ endpoint, keys: { p256dh: 'B'.repeat(64), auth: 'a'.repeat(24) } }),
  });
  expect(response.status).toBe(201);
}

describe('trusted-contact accounts', () => {
  it('offers an invitation that only the invitee can see', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    const bob = await signIn(base, '+919000000022');

    const created = await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Bob', phone: '+91 90000 00022' }),
    });
    expect(created.status).toBe(201);
    // The sender is never told whether the number has an account.
    expect(JSON.stringify(created.body)).not.toMatch(/invit|pending|linked/i);

    const bobInbox = await call(base, '/api/contact-links', { token: bob });
    expect(bobInbox.status).toBe(200);
    expect(bobInbox.body.links).toHaveLength(1);
    expect(bobInbox.body.links[0].status).toBe('pending');
    expect(bobInbox.body.links[0].senderLabel).toBe('+91 •••••• 0011');

    const aliceInbox = await call(base, '/api/contact-links', { token: alice });
    expect(aliceInbox.body.links).toHaveLength(0);
  });

  it('requires an account, not an anonymous device', async () => {
    const { base } = await harness();
    const response = await fetch(`${base}/api/contact-links`, { headers: { 'x-safepath-device': 'device-xyz-123456' } });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe('signin_required');
  });

  it('delivers a push alert only after the contact accepts', async () => {
    const { base, push } = await harness();
    const alice = await signIn(base, '+919000000011');
    const bob = await signIn(base, '+919000000022');
    await subscribe(base, bob);

    await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Bob', phone: '+919000000022' }),
    });

    const before = await call(base, '/api/sos', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ location: { lat: 19.9975, lon: 73.7898 } }),
    });
    expect(before.status).toBe(201);
    // Pending invite: SMS was skipped and no push was attempted.
    expect(push.sent).toHaveLength(0);
    expect((before.body as any).notifications.map((n: { channel: string }) => n.channel)).not.toContain('push');

    const inbox = await call(base, '/api/contact-links', { token: bob });
    await call(base, `/api/contact-links/${inbox.body.links[0].id}/accept`, { method: 'POST', token: bob });
    await call(base, `/api/sos/${before.body.session.id}/cancel`, { method: 'POST', token: alice });

    const after = await call(base, '/api/sos', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ location: { lat: 19.998, lon: 73.79 } }),
    });
    expect(after.status).toBe(201);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0].message.title).toContain('sent an SOS');
    expect(push.sent[0].message.url).toBe(after.body.sharePath);

    const pushRow = after.body.notifications.find((n: { channel: string }) => n.channel === 'push');
    expect(pushRow.status).toBe('sent');
    // SMS was off, so the only delivery that counts is the push.
    expect(after.body.delivered).toBe(true);
  });

  it('shows the sender a name the contact chose, and lets the contact acknowledge', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    const bob = await signIn(base, '+919000000022');

    await call(base, '/api/auth/profile', {
      method: 'PATCH',
      token: alice,
      body: JSON.stringify({ displayName: 'Asha R.' }),
    });

    await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Bob', phone: '+919000000022' }),
    });
    const inbox = await call(base, '/api/contact-links', { token: bob });
    expect(inbox.body.links[0].senderLabel).toBe('Asha R.');
    await call(base, `/api/contact-links/${inbox.body.links[0].id}/accept`, { method: 'POST', token: bob });

    const sos = await call(base, '/api/sos', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ location: { lat: 19.9975, lon: 73.7898 } }),
    });

    const alerts = await call(base, '/api/contact-sos', { token: bob });
    expect(alerts.status).toBe(200);
    expect(alerts.body.alerts).toHaveLength(1);
    expect(alerts.body.alerts[0]).toMatchObject({ senderLabel: 'Asha R.', acknowledged: false });
    expect(alerts.body.alerts[0].location).toEqual({ lat: 19.9975, lon: 73.7898 });

    const ack = await call(base, `/api/contact-sos/${sos.body.session.id}/ack`, { method: 'POST', token: bob });
    expect(ack.status).toBe(200);
    expect(ack.body.acknowledged).toBe(true);

    const senderView = await call(base, '/api/sos/active', { token: alice });
    expect(senderView.body.acks).toEqual([expect.objectContaining({ contactName: 'Bob' })]);
  });

  it('refuses acknowledgement from someone who is not a linked contact', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    const charlie = await signIn(base, '+919000000033');
    await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Bob', phone: '+919000000022' }),
    });
    const sos = await call(base, '/api/sos', { method: 'POST', token: alice, body: '{}' });

    const ack = await call(base, `/api/contact-sos/${sos.body.session.id}/ack`, { method: 'POST', token: charlie });
    expect(ack.status).toBe(404);
  });

  it('honours a decline: re-adding the number does not invite again', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    const eve = await signIn(base, '+919000000044');

    const created = await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Eve', phone: '+919000000044' }),
    });
    const inbox = await call(base, '/api/contact-links', { token: eve });
    await call(base, `/api/contact-links/${inbox.body.links[0].id}/decline`, { method: 'POST', token: eve });
    expect((await call(base, '/api/contact-links', { token: eve })).body.links).toHaveLength(0);

    await call(base, `/api/contacts/${created.body.contact.id}`, { method: 'DELETE', token: alice });
    await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Eve again', phone: '+919000000044' }),
    });

    expect((await call(base, '/api/contact-links', { token: eve })).body.links).toHaveLength(0);
  });

  it('revokes access when the sender removes the contact', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    const bob = await signIn(base, '+919000000022');
    const created = await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Bob', phone: '+919000000022' }),
    });
    const inbox = await call(base, '/api/contact-links', { token: bob });
    await call(base, `/api/contact-links/${inbox.body.links[0].id}/accept`, { method: 'POST', token: bob });
    expect((await call(base, '/api/contact-sos', { token: bob })).body.alerts).toEqual([]);

    await call(base, `/api/contacts/${created.body.contact.id}`, { method: 'DELETE', token: alice });
    const sos = await call(base, '/api/sos', { method: 'POST', token: alice, body: '{}' });
    expect(sos.status).toBe(409);
    expect(sos.body.error).toBe('no_trusted_contacts');
  });

  it('keeps push off, and says so, until VAPID keys exist', async () => {
    const disabled = new FakePush(false);
    const { base } = await harness(disabled);
    const bob = await signIn(base, '+919000000022');

    const config = await call(base, '/api/push/config', { token: bob });
    expect(config.body).toEqual({ enabled: false, publicKey: null });

    const response = await call(base, '/api/push/subscribe', {
      method: 'POST',
      token: bob,
      body: JSON.stringify({ endpoint: 'https://push.example.com/x', keys: { p256dh: 'B'.repeat(64), auth: 'a'.repeat(24) } }),
    });
    expect(response.status).toBe(503);
  });

  it('sends a test alert to the devices this account subscribed', async () => {
    const { base, push } = await harness();
    const bob = await signIn(base, '+919000000022');
    await subscribe(base, bob);

    const response = await call(base, '/api/push/test', { method: 'POST', token: bob });
    expect(response.status).toBe(200);
    expect(response.body.sent).toBe(1);
    expect(response.body.failed).toBe(0);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0].message).toMatchObject({
      title: 'Test alert from SafePath',
      body: 'If you can see this, SOS alerts will reach this phone.',
    });
  });

  it('says plainly when no phone is subscribed for a test alert', async () => {
    const { base } = await harness();
    const bob = await signIn(base, '+919000000022');
    const response = await call(base, '/api/push/test', { method: 'POST', token: bob });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('no_devices');
    expect(response.body.message).toContain('No device is subscribed');
  });

  it('rejects an http push endpoint', async () => {
    const { base } = await harness();
    const bob = await signIn(base, '+919000000022');
    const response = await call(base, '/api/push/subscribe', {
      method: 'POST',
      token: bob,
      body: JSON.stringify({ endpoint: 'http://push.example.com/x', keys: { p256dh: 'B'.repeat(64), auth: 'a'.repeat(24) } }),
    });
    expect(response.status).toBe(400);
  });

  it('attaches invitations sent before the account existed', async () => {
    const { base } = await harness();
    const alice = await signIn(base, '+919000000011');
    // Invite a number with no account yet.
    await call(base, '/api/contacts', {
      method: 'POST',
      token: alice,
      body: JSON.stringify({ name: 'Nisha', phone: '+919000000055' }),
    });

    const nisha = await call(base, '/api/auth/request-code', {
      method: 'POST',
      body: JSON.stringify({ identifier: '+91 90000 00055' }),
    });
    const verified = await call(base, '/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ identifier: '+919000000055', code: nisha.body.devCode }),
    });
    expect(verified.body.linkedInvites).toBe(1);

    const inbox = await call(base, '/api/contact-links', { token: verified.body.token });
    expect(inbox.body.links).toHaveLength(1);
  });
});
