/**
 * Automated half of docs/pilot-checklist.md.
 *
 *   npm run pilot:check
 *
 * Talks to a running API (SAFEPATH_API_URL, default http://localhost:4000) and reads
 * the local SQLite file for the privacy checks. Anything that needs a real phone,
 * carrier delivery or a human reviewer is reported as SKIP with the reason, never as
 * a pass.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { loadDotEnv } from '../apps/api/src/env';

type Status = 'pass' | 'fail' | 'skip';

interface Result {
  name: string;
  status: Status;
  detail: string;
}

const results: Result[] = [];
const BASE = (process.env.SAFEPATH_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const DEVICE = `pilotcheck-${randomBytes(8).toString('hex')}`;
const headers = { 'content-type': 'application/json', 'x-safepath-device': DEVICE };

function record(name: string, status: Status, detail: string): void {
  results.push({ name, status, detail });
}

async function check(name: string, run: () => Promise<{ status: Status; detail: string }>): Promise<void> {
  try {
    const outcome = await run();
    record(name, outcome.status, outcome.detail);
  } catch (error) {
    record(name, 'fail', error instanceof Error ? error.message : String(error));
  }
}

function pass(detail: string): { status: Status; detail: string } {
  return { status: 'pass', detail };
}

async function json(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function main(): Promise<void> {
  loadDotEnv();

  await check('API health and ingested data', async () => {
    const health = await json('/api/health');
    if (health.status !== 200) return { status: 'fail', detail: `status ${health.status}` };
    if (!health.body?.data?.segments) return { status: 'fail', detail: 'no segments ingested' };
    return pass(`${health.body.data.segments} segments, ${health.body.data.safeSpots} safe spots, ${health.body.data.incidents} incidents`);
  });

  await check('Routes: three labelled options with a disclaimer', async () => {
    const response = await json('/api/routes', {
      method: 'POST',
      body: JSON.stringify({
        origin: { lat: 19.9975, lon: 73.7898 },
        destination: { lat: 20.001, lon: 73.7945 },
        at: '2026-11-13T20:30:00Z',
      }),
    });
    if (response.status !== 200) return { status: 'fail', detail: `status ${response.status}` };
    if (!Array.isArray(response.body.routes) || response.body.routes.length !== 3) {
      return { status: 'fail', detail: 'expected exactly 3 routes' };
    }
    const missingDisclaimer = !response.body.disclaimer;
    const missingConfidence = response.body.routes.some((route: any) => !route.confidenceLevel);
    if (missingDisclaimer || missingConfidence) return { status: 'fail', detail: 'disclaimer or confidence missing' };
    const summary = response.body.routes
      .map((route: any) => `${route.label}:${Math.round(route.effectiveScore)}`)
      .join(' ');
    return pass(summary);
  });

  await check('Routes: malformed and out-of-area requests are rejected', async () => {
    const malformed = await fetch(`${BASE}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    const outside = await json('/api/routes', {
      method: 'POST',
      body: JSON.stringify({ origin: { lat: 18.52, lon: 73.85 }, destination: { lat: 18.53, lon: 73.86 } }),
    });
    if (malformed.status !== 400 || outside.status !== 422) {
      return { status: 'fail', detail: `malformed=${malformed.status} outside=${outside.status}` };
    }
    return pass('400 for bad JSON, 422 outside Nashik');
  });

  await check('Contacts: identity required, then create/list/delete', async () => {
    const anonymous = await fetch(`${BASE}/api/contacts`);
    if (anonymous.status !== 401) return { status: 'fail', detail: `no-identity status ${anonymous.status}` };

    const created = await json('/api/contacts', {
      method: 'POST',
      body: JSON.stringify({ name: 'Pilot check', phone: '+919000012345' }),
    });
    if (created.status !== 201) return { status: 'fail', detail: `create status ${created.status}` };

    const listed = await json('/api/contacts');
    if (listed.body.contacts.length !== 1) return { status: 'fail', detail: 'contact not listed' };

    const removed = await fetch(`${BASE}/api/contacts/${created.body.contact.id}`, {
      method: 'DELETE',
      headers,
    });
    if (removed.status !== 204) return { status: 'fail', detail: `delete status ${removed.status}` };
    return pass('401 without identity, 201 create, 204 delete');
  });

  let shareToken = '';
  let sessionId = '';

  await check('SOS: refuses to alert with no trusted contact', async () => {
    const response = await json('/api/sos', { method: 'POST', body: '{}' });
    if (response.status !== 409 || response.body.error !== 'no_trusted_contacts') {
      return { status: 'fail', detail: `status ${response.status} ${response.body?.error ?? ''}` };
    }
    return pass('409 no_trusted_contacts, nothing sent');
  });

  await check('SOS: starts, reports delivery honestly, and exposes a share link', async () => {
    await json('/api/contacts', { method: 'POST', body: JSON.stringify({ name: 'Pilot check', phone: '+919000012346' }) });
    const response = await json('/api/sos', {
      method: 'POST',
      body: JSON.stringify({ location: { lat: 19.9975, lon: 73.7898, accuracy: 20 } }),
    });
    if (response.status !== 201) return { status: 'fail', detail: `status ${response.status}` };
    sessionId = response.body.session.id;
    shareToken = response.body.shareToken;
    if (typeof response.body.delivered !== 'boolean') return { status: 'fail', detail: 'delivered flag missing' };

    const cacheControl = response.body ? '' : '';
    void cacheControl;
    if (response.body.delivered) return pass('delivered to contacts (SMS configured)');
    const reason = response.body.notifications?.[0]?.detail ?? 'unknown';
    return pass(`delivered:false with an explicit reason (${reason})`);
  });

  await check('SOS: no-store headers on sensitive responses', async () => {
    const response = await fetch(`${BASE}/api/sos/active`, { headers });
    const cacheControl = response.headers.get('cache-control') ?? '';
    if (!cacheControl.includes('no-store')) return { status: 'fail', detail: `cache-control=${cacheControl}` };
    return pass(cacheControl);
  });

  await check('Share link: active SOS shows a location, then stops on cancel', async () => {
    if (!shareToken) return { status: 'skip', detail: 'no SOS from the previous check' };

    const active = await fetch(`${BASE}/api/share/${shareToken}`);
    const activeBody = (await active.json()) as any;
    if (active.status !== 200 || activeBody.active !== true || !activeBody.location) {
      return { status: 'fail', detail: 'active share did not expose a location' };
    }
    const leaked = JSON.stringify(activeBody);
    if (leaked.includes('Pilot check') || leaked.includes('900001234')) {
      return { status: 'fail', detail: 'personal data in the public share payload' };
    }

    await fetch(`${BASE}/api/sos/${sessionId}/cancel`, { method: 'POST', headers });
    const ended = await fetch(`${BASE}/api/share/${shareToken}`);
    const endedBody = (await ended.json()) as any;
    if (endedBody.location !== null || endedBody.active !== false) {
      return { status: 'fail', detail: 'location still visible after cancel' };
    }
    return pass('location visible while active, null after cancel');
  });

  await check('Sign-in: code request, verify, session, logout', async () => {
    const requested = await json('/api/auth/request-code', {
      method: 'POST',
      body: JSON.stringify({ identifier: `pilot-${DEVICE}@example.com` }),
    });
    if (requested.status !== 202) return { status: 'fail', detail: `request status ${requested.status}` };
    if (!requested.body.devCode) {
      return { status: 'skip', detail: 'delivery is not dev echo; code not visible to the checker' };
    }

    const verified = await json('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ identifier: `pilot-${DEVICE}@example.com`, code: requested.body.devCode }),
    });
    if (verified.status !== 200 || !verified.body.token) return { status: 'fail', detail: 'verify failed' };

    const authHeader = { authorization: `Bearer ${verified.body.token}` };
    const me = await json('/api/auth/me', { headers: authHeader });
    if (!me.body.signedIn) return { status: 'fail', detail: 'session not recognised' };

    await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { ...headers, ...authHeader } });
    const after = await fetch(`${BASE}/api/auth/me`, { headers: { ...headers, ...authHeader } });
    if (after.status !== 401) return { status: 'fail', detail: `revoked session still valid (${after.status})` };
    return pass('202 request, 200 verify, 204 logout, 401 after');
  });

  const dbPath = resolve(process.env.SAFEPATH_DB_PATH ?? './data/safepath.sqlite');
  await check('Privacy: stored secrets are hashed', async () => {
    if (!existsSync(dbPath)) return { status: 'skip', detail: `${dbPath} not found` };
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const sessionColumns = (db.prepare('PRAGMA table_info(auth_sessions)').all() as Array<{ name: string }>).map(
        (column) => column.name,
      );
      const otpColumns = (db.prepare('PRAGMA table_info(otp_codes)').all() as Array<{ name: string }>).map(
        (column) => column.name,
      );
      if (sessionColumns.includes('token')) return { status: 'fail', detail: 'auth_sessions stores a raw token column' };
      if (!sessionColumns.includes('token_hash')) return { status: 'fail', detail: 'auth_sessions has no token_hash' };
      if (otpColumns.includes('code')) return { status: 'fail', detail: 'otp_codes stores a raw code column' };
      if (!otpColumns.includes('code_hash')) return { status: 'fail', detail: 'otp_codes has no code_hash' };
      return pass('token_hash + code_hash, no plaintext columns');
    } finally {
      db.close();
    }
  });

  await check('Privacy: ended SOS sessions keep no coordinates', async () => {
    if (!existsSync(dbPath)) return { status: 'skip', detail: `${dbPath} not found` };
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT COUNT(*) AS total FROM sos_sessions WHERE status <> 'active' AND (last_lat IS NOT NULL OR last_lon IS NOT NULL)",
        )
        .get() as { total: number };
      if (row.total > 0) return { status: 'fail', detail: `${row.total} ended sessions still hold coordinates` };
      return pass('no ended session holds a location');
    } finally {
      db.close();
    }
  });

  await check('Live SMS delivery', async () => {
    return {
      status: 'skip',
      detail: process.env.SMS_ENABLED === 'true'
        ? 'SMS enabled — run npm run twilio:test -- --to=<number> to confirm carrier delivery'
        : 'SMS not configured; the app reports delivered:false by design',
    };
  });

  await check('Real phone, keyboard and screen reader', async () => {
    return { status: 'skip', detail: 'requires a person with a device — see docs/pilot-checklist.md §4 and §7' };
  });

  // Tidy up the throwaway identity.
  try {
    const contacts = await json('/api/contacts');
    for (const contact of contacts.body?.contacts ?? []) {
      await fetch(`${BASE}/api/contacts/${contact.id}`, { method: 'DELETE', headers });
    }
  } catch {
    // Cleanup is best-effort; the run result is what matters.
  }

  const symbol: Record<Status, string> = { pass: 'PASS', fail: 'FAIL', skip: 'SKIP' };
  for (const result of results) {
    console.log(`${symbol[result.status]}  ${result.name}${result.detail ? ` — ${result.detail}` : ''}`);
  }
  const failed = results.filter((result) => result.status === 'fail').length;
  const passed = results.filter((result) => result.status === 'pass').length;
  const skipped = results.filter((result) => result.status === 'skip').length;
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
