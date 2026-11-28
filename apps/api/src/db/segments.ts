import type {
  IncidentSample,
  LitTag,
  RoadClass,
  SegmentFeatures,
} from '@safepath/scoring';
import type { Bbox } from '../bbox';
import type { Database } from './database';
import type { LatLon } from '../geo';

/** A segment as stored: the engine's features plus provenance and geometry for the map. */
export interface StoredSegment extends SegmentFeatures {
  city: string;
  osmWayId: number | null;
  sequence: number;
  centroid: LatLon;
  geometry: LatLon[];
  ingestedAt: string;
}

export interface SegmentRepository {
  /** Delete + reinsert one city's segments. Call inside a transaction. */
  replaceCity(city: string, segments: StoredSegment[]): void;
  count(city: string): number;
  latestIngest(city: string): string | null;
  listInBbox(city: string, bbox: Bbox, limit: number): StoredSegment[];
}

/** The engine's view of a segment. Incidents are joined separately — they change daily, geometry does not. */
export function toSegmentFeatures(segment: StoredSegment, incidents: IncidentSample[] | null = null): SegmentFeatures {
  return {
    id: segment.id,
    lengthMeters: segment.lengthMeters,
    roadClass: segment.roadClass,
    lit: segment.lit,
    lampDensityPer100m: segment.lampDensityPer100m,
    poiDensityPer100m: segment.poiDensityPer100m,
    openPoiCount: segment.openPoiCount,
    transitStopsNearby: segment.transitStopsNearby,
    incidents,
    darknessReports: segment.darknessReports,
    distanceToMainRoadMeters: segment.distanceToMainRoadMeters,
    isDeadEnd: segment.isDeadEnd,
    nearParkOrConstruction: segment.nearParkOrConstruction,
    nearestSafeSpotMeters: segment.nearestSafeSpotMeters,
  };
}

interface SegmentRow {
  id: string;
  city: string;
  osm_way_id: number | null;
  sequence: number;
  length_meters: number;
  road_class: string;
  lit: string | null;
  lamp_density_per_100m: number | null;
  poi_density_per_100m: number | null;
  open_poi_count: number | null;
  transit_stops_nearby: number | null;
  distance_to_main_road_m: number | null;
  is_dead_end: number | null;
  near_park_or_construction: number | null;
  nearest_safe_spot_m: number | null;
  centroid_lat: number;
  centroid_lon: number;
  geometry_json: string;
  ingested_at: string;
}

const NULLABLE_BOOLEAN_TO_SQL = (value: boolean | null): number | null =>
  value === null ? null : value ? 1 : 0;

const SQL_TO_NULLABLE_BOOLEAN = (value: number | null): boolean | null =>
  value === null ? null : value === 1;

export class SqliteSegmentRepository implements SegmentRepository {
  constructor(private readonly db: Database) {}

  replaceCity(city: string, segments: StoredSegment[]): void {
    this.db.prepare('DELETE FROM segments WHERE city = ?').run(city);
    const insert = this.db.prepare(`
      INSERT INTO segments (
        id, city, osm_way_id, sequence, length_meters, road_class, lit,
        lamp_density_per_100m, poi_density_per_100m, open_poi_count, transit_stops_nearby,
        distance_to_main_road_m, is_dead_end, near_park_or_construction, nearest_safe_spot_m,
        centroid_lat, centroid_lon, geometry_json, ingested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const segment of segments) {
      insert.run(
        segment.id,
        segment.city,
        segment.osmWayId,
        segment.sequence,
        segment.lengthMeters,
        segment.roadClass,
        segment.lit,
        segment.lampDensityPer100m,
        segment.poiDensityPer100m,
        segment.openPoiCount,
        segment.transitStopsNearby,
        segment.distanceToMainRoadMeters,
        NULLABLE_BOOLEAN_TO_SQL(segment.isDeadEnd),
        NULLABLE_BOOLEAN_TO_SQL(segment.nearParkOrConstruction),
        segment.nearestSafeSpotMeters,
        segment.centroid.lat,
        segment.centroid.lon,
        JSON.stringify(segment.geometry),
        segment.ingestedAt,
      );
    }
  }

  count(city: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM segments WHERE city = ?').get(city) as
      | { total: number }
      | undefined;
    return row?.total ?? 0;
  }

  latestIngest(city: string): string | null {
    const row = this.db.prepare('SELECT MAX(ingested_at) AS latest FROM segments WHERE city = ?').get(city) as
      | { latest: string | null }
      | undefined;
    return row?.latest ?? null;
  }

  listInBbox(city: string, bbox: Bbox, limit: number): StoredSegment[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM segments
         WHERE city = ? AND centroid_lat BETWEEN ? AND ? AND centroid_lon BETWEEN ? AND ?
         ORDER BY id
         LIMIT ?`,
      )
      .all(city, bbox.south, bbox.north, bbox.west, bbox.east, limit) as unknown as SegmentRow[];
    return rows.map(mapSegmentRow);
  }
}

export function mapSegmentRow(row: SegmentRow): StoredSegment {
  return {
    id: row.id,
    city: row.city,
    osmWayId: row.osm_way_id,
    sequence: row.sequence,
    lengthMeters: row.length_meters,
    roadClass: row.road_class as RoadClass,
    lit: row.lit as LitTag | null,
    lampDensityPer100m: row.lamp_density_per_100m,
    poiDensityPer100m: row.poi_density_per_100m,
    openPoiCount: row.open_poi_count,
    transitStopsNearby: row.transit_stops_nearby,
    incidents: null,
    darknessReports: 0,
    distanceToMainRoadMeters: row.distance_to_main_road_m,
    isDeadEnd: SQL_TO_NULLABLE_BOOLEAN(row.is_dead_end),
    nearParkOrConstruction: SQL_TO_NULLABLE_BOOLEAN(row.near_park_or_construction),
    nearestSafeSpotMeters: row.nearest_safe_spot_m,
    centroid: { lat: row.centroid_lat, lon: row.centroid_lon },
    geometry: JSON.parse(row.geometry_json) as LatLon[],
    ingestedAt: row.ingested_at,
  };
}
