import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { getReportsPool } from './pg';

/**
 * Crowdsourced safety reports — "this light is broken", "I was harassed here".
 *
 * These are the app's only records that a stranger writes, so they live in
 * Prisma Postgres (the SQLite pilot database stays read-mostly ingestion data).
 * Writes go through one INSERT with bind parameters; reads through one SELECT.
 */

/** Kinds the API accepts. `broken_light` is the one the scoring engine counts. */
export const REPORT_KINDS = ['broken_light', 'harassment', 'eve_teasing', 'stalking', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** A report starts unverified; Phase 2 raises `independent_reporters` before it counts. */
export const REPORT_STATUSES = ['pending', 'verified', 'rejected'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface SafetyReport {
  id: string;
  city: string;
  segmentId: string | null;
  kind: ReportKind;
  severity: number | null;
  lat: number | null;
  lon: number | null;
  note: string | null;
  status: ReportStatus;
  independentReporters: number;
  createdAt: string;
}

/** Everything a caller may set. Id, status and timestamp belong to the server. */
export interface NewSafetyReport {
  city: string;
  segmentId: string | null;
  kind: ReportKind;
  severity: number | null;
  lat: number | null;
  lon: number | null;
  note: string | null;
}

export interface ReportFilter {
  city: string;
  segmentId?: string | null;
  limit: number;
}

interface ReportRow {
  id: string;
  city: string;
  segment_id: string | null;
  kind: string;
  severity: number | null;
  lat: number | null;
  lon: number | null;
  note: string | null;
  status: string;
  independent_reporters: number;
  created_at: Date | string;
}

const COLUMNS = `id, city, segment_id, kind, severity, lat, lon, note, status, independent_reporters, created_at`;

export class PostgresReportRepository {
  constructor(private readonly pool: Pool) {}

  /** Null when DATABASE_URL is unset — the caller answers 503 rather than throwing. */
  static fromEnv(): PostgresReportRepository | null {
    const pool = getReportsPool();
    return pool ? new PostgresReportRepository(pool) : null;
  }

  async create(input: NewSafetyReport, now: Date): Promise<SafetyReport> {
    const id = `rpt_${randomUUID()}`;
    const { rows } = await this.pool.query<ReportRow>(
      `INSERT INTO reports (id, city, segment_id, kind, severity, lat, lon, note, status, independent_reporters, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', 1, $9)
       RETURNING ${COLUMNS}`,
      [
        id,
        input.city,
        input.segmentId,
        input.kind,
        input.severity,
        input.lat,
        input.lon,
        input.note,
        now.toISOString(),
      ],
    );
    return toReport(rows[0]!);
  }

  /** Newest first; an unknown segment simply returns no rows. */
  async list({ city, segmentId, limit }: ReportFilter): Promise<SafetyReport[]> {
    const params: unknown[] = [city];
    let sql = `SELECT ${COLUMNS} FROM reports WHERE city = $1`;
    if (segmentId) {
      params.push(segmentId);
      sql += ` AND segment_id = $${params.length}`;
    }
    params.push(limit);
    sql += ` ORDER BY created_at DESC, id LIMIT $${params.length}`;
    const { rows } = await this.pool.query<ReportRow>(sql, params);
    return rows.map(toReport);
  }

  async count(city: string): Promise<number> {
    const { rows } = await this.pool.query<{ total: string }>(
      'SELECT COUNT(*) AS total FROM reports WHERE city = $1',
      [city],
    );
    return Number(rows[0]?.total ?? 0);
  }
}

function toReport(row: ReportRow): SafetyReport {
  return {
    id: row.id,
    city: row.city,
    segmentId: row.segment_id,
    kind: row.kind as ReportKind,
    severity: row.severity,
    lat: row.lat,
    lon: row.lon,
    note: row.note,
    status: row.status as ReportStatus,
    independentReporters: Number(row.independent_reporters),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
  };
}