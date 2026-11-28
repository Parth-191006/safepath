import { describe, expect, it, vi } from 'vitest';
import { buildOrsBody, fetchOrsRoutes, parseOrsResponse } from '../src/routing/ors';
import { RouterError } from '../src/routing/types';

const request = {
  origin: { lat: 19.9975, lon: 73.7898 },
  destination: { lat: 20.001, lon: 73.795 },
};

const orsPayload = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { summary: { distance: 1200, duration: 900 } },
      geometry: {
        type: 'LineString',
        coordinates: [
          [73.7898, 19.9975],
          [73.792, 19.9985],
          [73.795, 20.001],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { summary: { distance: 1500, duration: 1050 } },
      geometry: {
        type: 'LineString',
        coordinates: [
          [73.7898, 19.9975],
          [73.793, 19.999],
          [73.795, 20.001],
        ],
      },
    },
  ],
};

describe('buildOrsBody', () => {
  it('sends lon/lat pairs and alternative-route parameters', () => {
    const body = buildOrsBody(request, 3);
    expect(body.coordinates).toEqual([
      [73.7898, 19.9975],
      [73.795, 20.001],
    ]);
    expect(body).toMatchObject({
      alternative_routes: { target_count: 3, weight_factor: 1.4, share_factor: 0.6 },
      instructions: false,
      units: 'm',
    });
  });
});

describe('parseOrsResponse', () => {
  it('maps features to raw routes with minutes and lat/lon order restored', () => {
    const routes = parseOrsResponse(orsPayload);
    expect(routes).toHaveLength(2);
    expect(routes[0]!.durationMinutes).toBe(15);
    expect(routes[0]!.coordinates[0]).toEqual({ lat: 19.9975, lon: 73.7898 });
    expect(routes[1]!.id).toBe('ors-2');
  });

  it('rejects an empty or malformed payload', () => {
    expect(() => parseOrsResponse({ features: [] })).toThrow(RouterError);
    expect(() => parseOrsResponse({})).toThrow(/no routes/);
    expect(() => parseOrsResponse({ features: [{ properties: {} }] })).toThrow(/no usable geometry/);
  });
});

describe('fetchOrsRoutes', () => {
  const options = { apiKey: 'test-key', profile: 'foot-walking' as const };

  it('calls the foot-walking geojson endpoint with the raw key in Authorization', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(orsPayload), { status: 200 }));
    const routes = await fetchOrsRoutes(request, { ...options, fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(routes).toHaveLength(2);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openrouteservice.org/v2/directions/foot-walking/geojson');
    expect((init.headers as Record<string, string>).authorization).toBe('test-key');
    expect(JSON.parse(String(init.body))).toMatchObject({ alternative_routes: { target_count: 3 } });
  });

  it('fails loudly on a rejected key instead of returning routes', async () => {
    const fetchImpl = vi.fn(async () => new Response('Forbidden', { status: 401 }));
    await expect(
      fetchOrsRoutes(request, { ...options, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow(/rejected the API key/);
  });

  it('maps rate limiting to 503', async () => {
    const fetchImpl = vi.fn(async () => new Response('Too many requests', { status: 429 }));
    const error = await fetchOrsRoutes(request, { ...options, fetchImpl: fetchImpl as unknown as typeof fetch }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RouterError);
    expect((error as RouterError).status).toBe(503);
  });

  it('refuses to run without a key', async () => {
    await expect(fetchOrsRoutes(request, { ...options, apiKey: '' })).rejects.toThrow(/ORS_API_KEY/);
  });

  it('reports network failures as router errors', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('socket hang up');
    });
    await expect(
      fetchOrsRoutes(request, { ...options, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow(/Could not reach OpenRouteService/);
  });
});
