import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createCodeSender, DevCodeSender, UnconfiguredCodeSender, type CodeSender } from '../src/auth/sender';
import { normaliseIdentifier } from '../src/auth/otp';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';

const city = loadCity('nashik');
const START = new Date('2026-11-14T09:00:00.000Z');
const PEPPER = 'test-pepper-that-is-long-enough';

let openDb: Database | null = null;

async function withApi(
  run: (baseUrl: string, clock: { current: Date }) => Promise<void>,
  options: { exposeCode?: boolean; sessionDays?: number; clock?: { current: Date }; codeSender?: CodeSender } = {},
): Promise<void> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);
  const clock = options.clock ?? { current: START };
  const app = createApp({
    db,
    city,
    now: () => clock.current,
    codeSender: options.codeSender ?? new DevCodeSender(),
    exposeCode: options.exposeCode ?? true,
    authPepper: PEPPER,
  });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, clock);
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

async function requestCode(baseUrl: string, identifier: string, device?: string) {
  const response = await fetch(`${baseUrl}/api/auth/request-code`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(device ? { 'x-safepath-device': device } : {}),
    },
    body: JSON.stringify({ identifier }),
  });
  return {
    status: response.status,
    body: (await response.json()) as { devCode?: string; delivery?: string; detail?: string; error?: string },
  };
}

async function verify(baseUrl: string, identifier: string, code: string, device?: string) {
  const response = await fetch(`${baseUrl}/api/auth/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(device ? { 'x-safepath-device': device } : {}),
    },
    body: JSON.stringify({ identifier, code }),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      token?: string;
      adoptedContacts?: number;
      user?: { id: string; identifier: string };
      error?: string;
      message?: string;
    },
  };
}

describe('requesting a sign-in code', () => {
  it('accepts an email or a phone and returns a dev code outside production', async () => {
    await withApi(async (baseUrl) => {
      const byPhone = await requestCode(baseUrl, '+91 98765 43210');
      expect(byPhone.status).toBe(202);
      expect(byPhone.body.delivery).toBe('dev');
      expect(byPhone.body.devCode).toMatch(/^\d{6}$/);

      const byEmail = await requestCode(baseUrl, 'Asha@Example.com');
      expect(byEmail.status).toBe(202);
      expect(byEmail.body.devCode).toMatch(/^\d{6}$/);
    });
  });

  it('rejects nonsense identifiers', async () => {
    await withApi(async (baseUrl) => {
      for (const identifier of ['ab', 'not an email', '1234']) {
        const result = await requestCode(baseUrl, identifier);
        expect(result.status).toBe(400);
        expect(result.body.error).toBe('invalid_identifier');
      }
    });
  });

  it('rate-limits code requests', async () => {
    await withApi(async (baseUrl) => {
      for (let index = 0; index < 5; index += 1) {
        expect((await requestCode(baseUrl, '+919876543210')).status).toBe(202);
      }
      const limited = await requestCode(baseUrl, '+919876543210');
      expect(limited.status).toBe(429);
    });
  });

  it('fails loudly when no channel can deliver, and never leaks a code', async () => {
    await withApi(
      async (baseUrl) => {
        const result = await requestCode(baseUrl, '+919876543210');
        expect(result.status).toBe(502);
        expect(result.body.error).toBe('code_delivery_failed');
        expect(JSON.stringify(result.body)).not.toMatch(/\d{6}/);
      },
      { exposeCode: false, codeSender: new UnconfiguredCodeSender('SMS is switched off on this server') },
    );
  });
});

describe('verifying a code', () => {
  it('issues a session for the right code and rejects a wrong one', async () => {
    await withApi(async (baseUrl) => {
      const requested = await requestCode(baseUrl, '+919876543210');
      const code = requested.body.devCode!;

      const wrong = await verify(baseUrl, '+919876543210', code === '000000' ? '111111' : '000000');
      expect(wrong.status).toBe(400);
      expect(wrong.body.error).toBe('invalid_code');
      expect(String(wrong.body.message)).toContain('attempts left');

      const good = await verify(baseUrl, '+919876543210', code);
      expect(good.status).toBe(200);
      expect(good.body.token).toMatch(/^[a-f0-9]{64}$/);
      expect(good.body.user?.identifier).toBe('+919876543210');
    });
  });

  it('makes a code single-use', async () => {
    await withApi(async (baseUrl) => {
      const code = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      expect((await verify(baseUrl, '+919876543210', code)).status).toBe(200);
      const reuse = await verify(baseUrl, '+919876543210', code);
      expect(reuse.status).toBe(400);
    });
  });

  it('rejects an expired code', async () => {
    await withApi(async (baseUrl, clock) => {
      const code = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      clock.current = new Date(START.getTime() + 11 * 60_000);
      const result = await verify(baseUrl, '+919876543210', code);
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('code_expired');
    });
  });

  it('locks out after five wrong attempts', async () => {
    await withApi(async (baseUrl) => {
      const code = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      const wrong = code === '000000' ? '111111' : '000000';
      for (let index = 0; index < 5; index += 1) {
        expect((await verify(baseUrl, '+919876543210', wrong)).status).toBe(400);
      }
      const locked = await verify(baseUrl, '+919876543210', code);
      expect(locked.status).toBe(429);
      expect(locked.body.error).toBe('too_many_attempts');
    });
  });

  it('keeps the newest code only', async () => {
    await withApi(async (baseUrl) => {
      const first = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      const second = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      if (first !== second) {
        expect((await verify(baseUrl, '+919876543210', first)).status).toBe(400);
      }
      expect((await verify(baseUrl, '+919876543210', second)).status).toBe(200);
    });
  });
});

describe('sessions', () => {
  it('uses the bearer token for contacts and SOS identity', async () => {
    await withApi(async (baseUrl) => {
      const code = (await requestCode(baseUrl, '+919876543210')).body.devCode!;
      const token = (await verify(baseUrl, '+919876543210', code)).body.token!;
      const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

      const created = await fetch(`${baseUrl}/api/contacts`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ name: 'Asha', phone: '+919876543211' }),
      });
      expect(created.status).toBe(201);

      const listed = await fetch(`${baseUrl}/api/contacts`, { headers: auth });
      expect(((await listed.json()) as { contacts: unknown[] }).contacts).toHaveLength(1);

      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: auth });
      const meBody = (await me.json()) as { signedIn: boolean; user: { identifier: string } };
      expect(meBody.signedIn).toBe(true);
      expect(meBody.user.identifier).toBe('+919876543210');
    });
  });

  it('adopts contacts saved against this browser before signing in', async () => {
    await withApi(async (baseUrl) => {
      const device = 'device-adopt-aaaaaaaaaaaa';
      const saved = await fetch(`${baseUrl}/api/contacts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-safepath-device': device },
        body: JSON.stringify({ name: 'Asha', phone: '+919876543210' }),
      });
      expect(saved.status).toBe(201);

      const code = (await requestCode(baseUrl, '+919876543210', device)).body.devCode!;
      const verified = await verify(baseUrl, '+919876543210', code, device);
      expect(verified.body.adoptedContacts).toBe(1);

      const listed = await fetch(`${baseUrl}/api/contacts`, {
        headers: { authorization: `Bearer ${verified.body.token}` },
      });
      const body = (await listed.json()) as { contacts: Array<{ name: string }> };
      expect(body.contacts.map((contact) => contact.name)).toEqual(['Asha']);
    });
  });

  it('revokes the session on logout', async () => {
    await withApi(async (baseUrl) => {
      const code = (await requestCode(baseUrl, 'asha@example.com')).body.devCode!;
      const token = (await verify(baseUrl, 'asha@example.com', code)).body.token!;
      const auth = { authorization: `Bearer ${token}` };

      expect((await fetch(`${baseUrl}/api/auth/me`, { headers: auth })).status).toBe(200);
      const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: auth });
      expect(logout.status).toBe(204);

      const after = await fetch(`${baseUrl}/api/auth/me`, { headers: auth });
      expect(after.status).toBe(401);
      expect(((await after.json()) as { error: string }).error).toBe('session_expired');
    });
  });

  it('rejects a garbage bearer token instead of falling back to the device', async () => {
    await withApi(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/contacts`, {
        headers: {
          authorization: 'Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          'x-safepath-device': 'device-aaaaaaaaaaaaaaaa',
        },
      });
      expect(response.status).toBe(401);
    });
  });
});

describe('sign-in channel selection', () => {
  it('only uses SMS when enabled and fully configured', () => {
    expect(createCodeSender({ NODE_ENV: 'production' }).sender.channel).toBe('none');
    expect(createCodeSender({ NODE_ENV: 'test' }).sender.channel).toBe('dev');
    expect(createCodeSender({ NODE_ENV: 'production', SAFEPATH_DEV_CODES: 'true' }).sender.channel).toBe('none');
    expect(
      createCodeSender({
        NODE_ENV: 'production',
        SMS_ENABLED: 'true',
        TWILIO_ACCOUNT_SID: 'AC1',
        TWILIO_AUTH_TOKEN: 't',
        TWILIO_FROM_NUMBER: '+911234567890',
      }).sender.channel,
    ).toBe('sms');
  });

  it('normalises identifiers and rejects ambiguous input', () => {
    expect(normaliseIdentifier('  Asha@Example.COM ')).toEqual({ identifier: 'asha@example.com', kind: 'email' });
    expect(normaliseIdentifier('+91 98765 43210')).toEqual({ identifier: '+919876543210', kind: 'phone' });
    expect(normaliseIdentifier('call me')).toBeNull();
  });
});
