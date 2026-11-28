import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import { SqliteIncidentRepository } from '../src/db/incidents';
import { SqliteSegmentRepository } from '../src/db/segments';
import { lineLengthMeters, type LatLon } from '../src/geo';
import type { StoredSegment } from '../src/db/segments';
import { storedSegment } from './helpers';

const city = loadCity('nashik');

const n1: LatLon = { lat: 19.999, lon: 73.789 };
const n2: LatLon = { lat: 19.999, lon: 73.79 };
const n3: LatLon = { lat: 19.9996, lon: 73.79 };
const n4: LatLon = { lat: 19.9996, lon: 73.789 };

function edge(id: string, geometry: LatLon[], overrides: Partial<StoredSegment> = {}): StoredSegment {
  return storedSegment({
    id,
    geometry,
    centroid: {
      lat: (geometry[0]!.lat + geometry[geometry.length - 1]!.lat) / 2,
      lon: (geometry[0]!.lon + geometry[geometry.length - 1]!.lon) / 2,
    },
    lengthMeters: lineLengthMeters(geometry),
    // Model the real Nashik data: no lit tags, no lamps, POIs gated to unknown.
    lit: null,
    lampDensityPer100m: null,
    poiDensityPer100m: null,
    openPoiCount: null,
    ...overrides,
  });
}

const rectangle: StoredSegment[] = [
  edge('s-n1n2', [n1, n2]),
  edge('s-n2n3', [n2, n3]),
  edge('s-n3n4', [n3, n4]),
  edge('s-n4n1', [n4, n1]),
  edge('s-n1n3', [n1, n3]),
];

let openDb: Database | null = null;

async function withApi(
  segments: StoredSegment[],
  run: (baseUrl: string) => Promise<void>,
  incidents: Array<Parameters<SqliteIncidentRepository['upsertMany']>[0][number]> = [],
): Promise<void> {
  const db = openDatabase(':memory:');
  openDb = db;
  migrate(db);
  new SqliteSegmentRepository(db).replaceCity(city.id, segments);
  if (incidents.length > 0) new SqliteIncidentRepository(db).upsertMany(incidents);

  const app = createApp({ db, city, now: () => new Date('2026-11-13T20:30:00.000Z') });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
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

const body = {
  origin: { lat: n1.lat, lon: n1.lon },
  destination: { lat: n3.lat, lon: n3.lon },
  at: '2026-11-13T20:30:00Z',
};

async function postJson(baseUrl: string, payload: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/routes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('POST /api/routes', () => {
  it('returns three labelled, scored routes with geometry and a disclaimer', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const response = await postJson(baseUrl, body);
      expect(response.status).toBe(200);

      const payload = (await response.json()) as {
        city: string;
        timeOfDay: string;
        router: string;
        disclaimer: string;
        notes: string[];
        routes: Array<{
          label: string;
          score: number;
          effectiveScore: number;
          confidenceLevel: string;
          reason: string;
          durationMinutes: number;
          extraMinutes: number;
          geometry: { type: string; coordinates: number[][] };
          segments: Array<{ id: string; score: number; factors: Array<{ factor: string; note: string }> }>;
        }>;
      };

      expect(payload.city).toBe('nashik');
      expect(payload.router).toBe('local-graph');
      expect(payload.timeOfDay).toBe('lateNight'); // 20:30 UTC = 02:00 IST
      expect(payload.disclaimer).toContain('not a guarantee');
      expect(payload.notes[0]).toContain('ORS_API_KEY');

      expect(payload.routes).toHaveLength(3);
      const labels = payload.routes.map((route) => route.label);
      expect(new Set(labels).size).toBe(3);
      expect(labels).toContain('safest');
      const effectiveScores = payload.routes.map((route) => route.effectiveScore);
      expect([...effectiveScores].sort((a, b) => b - a)).toEqual(effectiveScores);
      for (const route of payload.routes) {
        expect(route.score).toBeGreaterThanOrEqual(0);
        expect(route.score).toBeLessThanOrEqual(100);
        expect(route.geometry.type).toBe('LineString');
        expect(route.geometry.coordinates.length).toBeGreaterThanOrEqual(2);
        expect(route.segments.length).toBeGreaterThan(0);
        expect(route.reason.length).toBeGreaterThan(0);
      }

      // Whatever is genuinely quickest must report zero extra time.
      const quickest = Math.min(...payload.routes.map((route) => route.durationMinutes));
      const quickestRoute = payload.routes.find((route) => route.durationMinutes === quickest)!;
      expect(quickestRoute.extraMinutes).toBe(0);
      // A route labelled "fastest" must really be the quickest one.
      const labelledFastest = payload.routes.find((route) => route.label === 'fastest');
      if (labelledFastest) expect(labelledFastest.durationMinutes).toBe(quickest);
    });
  });

  it('exposes per-segment factors so the UI can explain a score', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const payload = (await (await postJson(baseUrl, body)).json()) as {
        routes: Array<{ segments: Array<{ factors: Array<{ factor: string; score: number; confidence: number; note: string }> }> }>;
      };
      const factors = payload.routes[0]!.segments[0]!.factors;
      expect(factors).toHaveLength(6);
      expect(factors.map((factor) => factor.factor)).toEqual([
        'lighting',
        'activity',
        'footfall',
        'incidents',
        'isolation',
        'safeSpots',
      ]);
      // No lit tags and no lamp data in this fixture: neutral score, low confidence.
      const lighting = factors.find((factor) => factor.factor === 'lighting')!;
      expect(lighting.score).toBe(50);
      expect(lighting.confidence).toBeLessThan(0.3);
    });
  });

  it('joins incidents into the segments they sit on', async () => {
    const incidents = [
      {
        id: 'inc-1',
        city: city.id,
        kind: 'harassment',
        severity: 0.9,
        lat: 19.9993,
        lon: 73.7895,
        occurredAt: '2026-11-01T00:00:00.000Z',
        source: 'official' as const,
        verified: true,
        note: 'SAMPLE',
      },
    ];

    await withApi(rectangle, async (baseUrl) => {
      const payload = (await (await postJson(baseUrl, body)).json()) as {
        routes: Array<{ segments: Array<{ id: string; factors: Array<{ factor: string; score: number }> }> }>;
      };

      const incidentScores = payload.routes.flatMap((route) =>
        route.segments
          .filter((segment) => segment.id === 's-n1n3')
          .flatMap((segment) => segment.factors.filter((factor) => factor.factor === 'incidents')),
      );
      expect(incidentScores.length).toBeGreaterThan(0);
      expect(incidentScores.every((factor) => factor.score < 50)).toBe(true);
    }, incidents);
  });

  it('defaults the clock to the server time when `at` is absent', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const { at: _ignored, ...withoutAt } = body;
      const payload = (await (await postJson(baseUrl, withoutAt)).json()) as { at: string; timeOfDay: string };
      expect(payload.timeOfDay).toBe('lateNight'); // injected clock: 02:00 IST
      expect(payload.at).toBe('2026-11-13T20:30:00.000Z');
    });
  });

  it('rejects a malformed request body with 400', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const response = await postJson(baseUrl, { origin: { lat: 19.999, lon: 73.789 } });
      expect(response.status).toBe(400);
      const payload = (await response.json()) as { error: string; issues: string[] };
      expect(payload.error).toBe('invalid_request');
      expect(payload.issues.join(' ')).toContain('destination');
    });
  });

  it('rejects malformed JSON with 400, not 500', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/routes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"origin":',
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_json' });
    });
  });

  it('rejects points outside the pilot city with 422', async () => {
    await withApi(rectangle, async (baseUrl) => {
      const response = await postJson(baseUrl, { ...body, origin: { lat: 18.52, lon: 73.85 } });
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toBe('outside_city');
    });
  });

  it('tells the caller to ingest data when the city is empty', async () => {
    await withApi([], async (baseUrl) => {
      const response = await postJson(baseUrl, body);
      expect(response.status).toBe(503);
      const payload = (await response.json()) as { error: string; message: string };
      expect(payload.error).toBe('no_city_data');
      expect(payload.message).toContain('npm run ingest');
    });
  });
});
