-- Crowdsourced safety reports (Prisma Postgres).
--
-- This is the one feature that lives in Postgres; segments, safe spots, incidents
-- and SOS stay in the SQLite pilot database. Applied in name order by
-- scripts/db-migrate.mjs, and safe to re-run: create-if-not-exists only, no drops.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  city TEXT NOT NULL,
  segment_id TEXT,
  kind TEXT NOT NULL,
  severity DOUBLE PRECISION CHECK (severity IS NULL OR (severity >= 0 AND severity <= 1)),
  lat DOUBLE PRECISION CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90)),
  lon DOUBLE PRECISION CHECK (lon IS NULL OR (lon >= -180 AND lon <= 180)),
  note TEXT,
  -- 'pending' until enough independent reporters agree; see README's Phase 2 notes.
  status TEXT NOT NULL DEFAULT 'pending',
  independent_reporters INTEGER NOT NULL DEFAULT 1 CHECK (independent_reporters >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reports_city_created ON reports (city, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_segment_created ON reports (segment_id, created_at DESC);