import type { IncidentSource } from '@safepath/scoring';
import type { Database } from './database';
import { haversineMeters, type LatLon } from '../geo';

export interface StoredIncident {
  id: string;
  city: string;
  kind: string;
  severity: number;
  lat: number;
  lon: number;
  occurredAt: string;
  source: IncidentSource;
  verified: boolean;
  note: string | null;
}

/** What the scoring engine needs: severity plus how long ago it happened. */
export interface IncidentNearby {
  id: string;
  kind: string;
  severity: number;
  daysAgo: number;
  source: IncidentSource;
  occurredAt: string;
  verified: boolean;
}

export interface IncidentRepository {
  upsertMany(incidents: StoredIncident[]): void;
  count(city: string): number;
  latestOccurredAt(city: string): string | null;
  listAll(city: string): StoredIncident[];
  findWithin(city: string, point: LatLon, radiusMeters: number, now: Date, limit?: number): IncidentNearby[];
}

interface IncidentRow {
  id: string;
  kind: string;
  severity: number;
  lat: number;
  lon: number;
  occurred_at: string;
  source: string;
  verified: number;
  note: string | null;
}

const DAY_MS = 86_400_000;

export class SqliteIncidentRepository implements IncidentRepository {
  constructor(private readonly db: Database) {}

  upsertMany(incidents: StoredIncident[]): void {
    const insert = this.db.prepare(`
      INSERT INTO incidents (id, city, kind, severity, lat, lon, occurred_at, source, verified, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        severity = excluded.severity,
        lat = excluded.lat,
        lon = excluded.lon,
        occurred_at = excluded.occurred_at,
        source = excluded.source,
        verified = excluded.verified,
        note = excluded.note
    `);
    for (const incident of incidents) {
      insert.run(
        incident.id,
        incident.city,
        incident.kind,
        incident.severity,
        incident.lat,
        incident.lon,
        incident.occurredAt,
        incident.source,
        incident.verified ? 1 : 0,
        incident.note,
      );
    }
  }

  count(city: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM incidents WHERE city = ?').get(city) as
      | { total: number }
      | undefined;
    return row?.total ?? 0;
  }

  latestOccurredAt(city: string): string | null {
    const row = this.db.prepare('SELECT MAX(occurred_at) AS latest FROM incidents WHERE city = ?').get(city) as
      | { latest: string | null }
      | undefined;
    return row?.latest ?? null;
  }

  /** All incidents for a city — loaded once per network build, then indexed in memory. */
  listAll(city: string): StoredIncident[] {
    const rows = this.db
      .prepare('SELECT * FROM incidents WHERE city = ? ORDER BY occurred_at DESC')
      .all(city) as unknown as IncidentRow[];
    return rows.map((row) => ({
      id: row.id,
      city,
      kind: row.kind,
      severity: row.severity,
      lat: row.lat,
      lon: row.lon,
      occurredAt: row.occurred_at,
      source: row.source as IncidentSource,
      verified: row.verified === 1,
      note: row.note,
    }));
  }

  /**
   * Incidents near a point, with `daysAgo` computed against `now` so the engine's
   * time decay stays pure and testable (no clock inside the scoring package).
   */
  findWithin(city: string, point: LatLon, radiusMeters: number, now: Date, limit = 200): IncidentNearby[] {
    const latDelta = radiusMeters / 110_574;
    const lonDelta = radiusMeters / (111_320 * Math.max(0.01, Math.cos((point.lat * Math.PI) / 180)));
    const rows = this.db
      .prepare(
        `SELECT id, kind, severity, lat, lon, occurred_at, source, verified FROM incidents
         WHERE city = ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
         ORDER BY occurred_at DESC LIMIT ?`,
      )
      .all(
        city,
        point.lat - latDelta,
        point.lat + latDelta,
        point.lon - lonDelta,
        point.lon + lonDelta,
        limit,
      ) as unknown as IncidentRow[];

    const nearby: IncidentNearby[] = [];
    for (const row of rows) {
      const distance = haversineMeters(point, { lat: row.lat, lon: row.lon });
      if (distance > radiusMeters) continue;
      nearby.push({
        id: row.id,
        kind: row.kind,
        severity: row.severity,
        daysAgo: Math.max(0, Math.round(((now.getTime() - Date.parse(row.occurred_at)) / DAY_MS) * 10) / 10),
        source: row.source as IncidentSource,
        occurredAt: row.occurred_at,
        verified: row.verified === 1,
      });
    }
    return nearby;
  }
}
