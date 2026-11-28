import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { loadCity } from '../src/city';
import { createGeocodeHandler } from '../src/geocode';

const city = loadCity('nashik');

const photonPayload = {
  features: [
    {
      geometry: { coordinates: [73.7898, 19.9975] },
      properties: { name: 'College Road', street: 'College Road', city: 'Nashik', state: 'Maharashtra', country: 'India' },
    },
    {
      geometry: { coordinates: [73.78, 20.0] },
      properties: { name: 'CBS', city: 'Nashik' },
    },
  ],
};

async function withGeocode(
  options: { fetchImpl?: typeof fetch; rateLimitPerMinute?: number; now?: () => number },
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.get('/api/geocode', createGeocodeHandler({ city, ...options }));
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('GET /api/geocode', () => {
  it('maps provider results into label/name/coordinates', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(photonPayload), { status: 200 }));
    await withGeocode({ fetchImpl: fetchImpl as unknown as typeof fetch }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/geocode?q=college%20road`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { results: Array<{ label: string; lat: number; lon: number }> };
      expect(body.results).toHaveLength(2);
      expect(body.results[0]).toMatchObject({ lat: 19.9975, lon: 73.7898 });
      expect(body.results[0]!.label).toContain('Nashik');

      const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
      expect(String(url)).toContain('limit=5');
      expect(String(url)).toContain(`lat=${city.center.lat}`);
      expect((init.headers as Record<string, string>)['user-agent']).toContain('SafePath');
    });
  });

  it('serves repeat searches from cache without calling the provider again', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(photonPayload), { status: 200 }));
    await withGeocode({ fetchImpl: fetchImpl as unknown as typeof fetch }, async (baseUrl) => {
      await fetch(`${baseUrl}/api/geocode?q=gangapur`);
      const second = await fetch(`${baseUrl}/api/geocode?q=GANGAPUR`);
      const body = (await second.json()) as { cached: boolean };
      expect(body.cached).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  it('rejects very short queries', async () => {
    await withGeocode({}, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/geocode?q=a`);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe('invalid_query');
    });
  });

  it('rate-limits abusive clients', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(photonPayload), { status: 200 }));
    await withGeocode(
      { fetchImpl: fetchImpl as unknown as typeof fetch, rateLimitPerMinute: 2, now: () => 1_000_000 },
      async (baseUrl) => {
        await fetch(`${baseUrl}/api/geocode?q=nashik`);
        await fetch(`${baseUrl}/api/geocode?q=pune`);
        const third = await fetch(`${baseUrl}/api/geocode?q=deolali`);
        expect(third.status).toBe(429);
        expect(((await third.json()) as { error: string }).error).toBe('rate_limited');
      },
    );
  });

  it('fails with 502 and a safe message when the provider errors', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 500 }));
    await withGeocode({ fetchImpl: fetchImpl as unknown as typeof fetch }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/geocode?q=college%20road`);
      expect(response.status).toBe(502);
      const body = (await response.json()) as { error: string; message: string };
      expect(body.error).toBe('geocode_failed');
      expect(body.message).not.toContain('500');
    });
  });

  it('drops unusable provider features instead of inventing coordinates', async () => {
    const broken = {
      features: [
        { geometry: { coordinates: [] }, properties: { name: 'Nowhere' } },
        { geometry: {}, properties: { name: 'No point' } },
        { geometry: { coordinates: [73.79, 19.99] }, properties: {} },
      ],
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(broken), { status: 200 }));
    await withGeocode({ fetchImpl: fetchImpl as unknown as typeof fetch }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/geocode?q=test`);
      const body = (await response.json()) as { results: unknown[] };
      expect(body.results).toEqual([]);
    });
  });
});
