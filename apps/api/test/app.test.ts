import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadCity } from '../src/city';
import { migrate, openDatabase, type Database } from '../src/db/database';
import { SqliteSegmentRepository } from '../src/db/segments';
import { storedSegment } from './helpers';

const city = loadCity('nashik');

function seededDb(): Database {
  const db = openDatabase(':memory:');
  migrate(db);
  new SqliteSegmentRepository(db).replaceCity(city.id, [
    storedSegment({ id: 'seg-inside-1' }),
    storedSegment({ id: 'seg-inside-2', lit: 'no' }),
    storedSegment({ id: 'seg-outside', centroid: { lat: 20.05, lon: 73.86 } }),
  ]);
  return db;
}

/** Start the app on an ephemeral port, run assertions, then close it. */
async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const db = seededDb();
  const app = createApp({ db, city, now: () => new Date('2026-11-13T12:00:00.000Z') });
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

describe('GET /api/health', () => {
  it('reports status, city and stored data counts', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/health`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        status: string;
        city: { id: string; timeZone: string };
        data: { segments: number };
        time: string;
      };
      expect(body.status).toBe('ok');
      expect(body.city.id).toBe('nashik');
      expect(body.city.timeZone).toBe('Asia/Kolkata');
      expect(body.data.segments).toBe(3);
      expect(body.time).toBe('2026-11-13T12:00:00.000Z');
    });
  });
});

describe('GET /api/segments', () => {
  it('returns segments inside the requested bbox', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/segments?bbox=19.99,73.78,20.00,73.80&limit=10`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { count: number; truncated: boolean; segments: Array<{ id: string }> };
      expect(body.count).toBe(2);
      expect(body.truncated).toBe(false);
      expect(body.segments.map((segment) => segment.id).sort()).toEqual(['seg-inside-1', 'seg-inside-2']);
    });
  });

  it('returns features the scoring engine can consume', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/segments?limit=1`);
      const body = (await response.json()) as {
        segments: Array<{ features: { id: string; roadClass: string; incidents: unknown; darknessReports: number } }>;
      };
      const features = body.segments[0]!.features;
      expect(features.roadClass).toBe('residential');
      expect(features.incidents).toBeNull();
      expect(features.darknessReports).toBe(0);
    });
  });

  it('caps results and reports truncation', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/segments?limit=1`);
      const body = (await response.json()) as { count: number; truncated: boolean };
      expect(body.count).toBe(1);
      expect(body.truncated).toBe(true);
    });
  });

  it('rejects an invalid bbox with 400', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/segments?bbox=20.06,73.72,19.93,73.87`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string };
      expect(body.error).toBe('invalid_bbox');
    });
  });

  it('defaults the bbox to the city extent', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/segments`);
      const body = (await response.json()) as { bbox: { south: number }; count: number };
      expect(body.bbox.south).toBe(city.bbox.south);
      expect(body.count).toBe(3);
    });
  });
});

describe('unknown routes', () => {
  it('returns a JSON 404', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/nope`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    });
  });
});
