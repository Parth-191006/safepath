import type { Bbox } from '../bbox';
import type { Database } from './database';
import { haversineMeters, type LatLon } from '../geo';

export type SafeSpotKind = 'police' | 'hospital' | 'pharmacy' | 'fuel' | 'shop24x7';

export interface StoredSafeSpot {
  id: string;
  city: string;
  kind: SafeSpotKind;
  name: string | null;
  lat: number;
  lon: number;
  is24x7: boolean;
  openingHours: string | null;
  source: string;
}

export interface SafeSpotRepository {
  replaceCity(city: string, spots: StoredSafeSpot[]): void;
  count(city: string): number;
  listInBbox(city: string, bbox: Bbox, limit: number): StoredSafeSpot[];
  nearest(city: string, point: LatLon, maxMeters: number): { spot: StoredSafeSpot; distanceMeters: number } | null;
}

interface SafeSpotRow {
  id: string;
  city: string;
  kind: string;
  name: string | null;
  lat: number;
  lon: number;
  is_24x7: number;
  opening_hours: string | null;
  source: string;
}

export class SqliteSafeSpotRepository implements SafeSpotRepository {
  constructor(private readonly db: Database) {}

  replaceCity(city: string, spots: StoredSafeSpot[]): void {
    this.db.prepare('DELETE FROM safe_spots WHERE city = ?').run(city);
    const insert = this.db.prepare(`
      INSERT INTO safe_spots (id, city, kind, name, lat, lon, is_24x7, opening_hours, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updatedAt = new Date().toISOString();
    for (const spot of spots) {
      insert.run(
        spot.id,
        spot.city,
        spot.kind,
        spot.name,
        spot.lat,
        spot.lon,
        spot.is24x7 ? 1 : 0,
        spot.openingHours,
        spot.source,
        updatedAt,
      );
    }
  }

  count(city: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM safe_spots WHERE city = ?').get(city) as
      | { total: number }
      | undefined;
    return row?.total ?? 0;
  }

  listInBbox(city: string, bbox: Bbox, limit: number): StoredSafeSpot[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM safe_spots
         WHERE city = ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
         ORDER BY id LIMIT ?`,
      )
      .all(city, bbox.south, bbox.north, bbox.west, bbox.east, limit) as unknown as SafeSpotRow[];
    return rows.map(mapSafeSpotRow);
  }

  nearest(city: string, point: LatLon, maxMeters: number): { spot: StoredSafeSpot; distanceMeters: number } | null {
    const latDelta = maxMeters / 110_574;
    const lonDelta = maxMeters / (111_320 * Math.max(0.01, Math.cos((point.lat * Math.PI) / 180)));
    const rows = this.db
      .prepare(
        `SELECT * FROM safe_spots
         WHERE city = ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
      )
      .all(
        city,
        point.lat - latDelta,
        point.lat + latDelta,
        point.lon - lonDelta,
        point.lon + lonDelta,
      ) as unknown as SafeSpotRow[];

    let best: { spot: StoredSafeSpot; distanceMeters: number } | null = null;
    for (const row of rows) {
      const spot = mapSafeSpotRow(row);
      const distanceMeters = haversineMeters(point, { lat: spot.lat, lon: spot.lon });
      if (distanceMeters > maxMeters) continue;
      if (!best || distanceMeters < best.distanceMeters) best = { spot, distanceMeters };
    }
    return best;
  }
}

function mapSafeSpotRow(row: SafeSpotRow): StoredSafeSpot {
  return {
    id: row.id,
    city: row.city,
    kind: row.kind as SafeSpotKind,
    name: row.name,
    lat: row.lat,
    lon: row.lon,
    is24x7: row.is_24x7 === 1,
    openingHours: row.opening_hours,
    source: row.source,
  };
}
