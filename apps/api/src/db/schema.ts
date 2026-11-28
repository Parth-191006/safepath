/**
 * Phase 1 schema. Tables for later steps (reports, trips) exist now so the data
 * model is reviewable in one place; only the ingestion, routing and SOS paths are
 * written to so far.
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
  // New databases get the device-aware shape immediately; `ensureDeviceIdentity`
  // upgrades databases created before SOS existed.
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    display_name TEXT,
    password_hash TEXT,
    device_hash TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (email IS NOT NULL OR phone IS NOT NULL OR device_hash IS NOT NULL)
  )`,

  `CREATE TABLE IF NOT EXISTS otp_codes (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_otp_identifier ON otp_codes(identifier, created_at)`,

  `CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)`,

  `CREATE TABLE IF NOT EXISTS trusted_contacts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    relationship TEXT,
    verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_trusted_contacts_user ON trusted_contacts(user_id)`,

  `CREATE TABLE IF NOT EXISTS segments (
    id TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    osm_way_id INTEGER,
    sequence INTEGER NOT NULL,
    length_meters REAL NOT NULL,
    road_class TEXT NOT NULL,
    lit TEXT,
    lamp_density_per_100m REAL,
    poi_density_per_100m REAL,
    open_poi_count INTEGER,
    transit_stops_nearby INTEGER,
    distance_to_main_road_m REAL,
    is_dead_end INTEGER,
    near_park_or_construction INTEGER,
    nearest_safe_spot_m REAL,
    centroid_lat REAL NOT NULL,
    centroid_lon REAL NOT NULL,
    geometry_json TEXT NOT NULL,
    ingested_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_segments_city ON segments(city)`,
  `CREATE INDEX IF NOT EXISTS idx_segments_city_position ON segments(city, centroid_lat, centroid_lon)`,

  `CREATE TABLE IF NOT EXISTS safe_spots (
    id TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    is_24x7 INTEGER NOT NULL DEFAULT 0,
    opening_hours TEXT,
    source TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_safe_spots_city ON safe_spots(city)`,

  `CREATE TABLE IF NOT EXISTS incidents (
    id TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    kind TEXT NOT NULL,
    severity REAL NOT NULL CHECK (severity >= 0 AND severity <= 1),
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    occurred_at TEXT NOT NULL,
    source TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_incidents_city_time ON incidents(city, occurred_at)`,

  `CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    city TEXT NOT NULL,
    segment_id TEXT,
    kind TEXT NOT NULL,
    severity REAL,
    lat REAL,
    lon REAL,
    note TEXT,
    photo_path TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    independent_reporters INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reports_segment ON reports(segment_id, created_at)`,

  `CREATE TABLE IF NOT EXISTS trips (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    city TEXT NOT NULL,
    origin_label TEXT,
    dest_label TEXT,
    route_json TEXT,
    share_token TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'planned',
    checkin_due_at TEXT,
    started_at TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS sos_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    trip_id TEXT REFERENCES trips(id) ON DELETE SET NULL,
    token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    started_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ended_at TEXT,
    last_lat REAL,
    last_lon REAL,
    last_fix_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sos_sessions_expiry ON sos_sessions(status, expires_at)`,

  // One row per contact per SOS attempt: a delivery record that survives even if
  // the session is later cancelled, so "did anyone actually get told?" is answerable.
  `CREATE TABLE IF NOT EXISTS sos_notifications (
    id TEXT PRIMARY KEY,
    sos_id TEXT NOT NULL REFERENCES sos_sessions(id) ON DELETE CASCADE,
    contact_id TEXT REFERENCES trusted_contacts(id) ON DELETE SET NULL,
    contact_name TEXT NOT NULL,
    contact_phone TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    twilio_sid TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sos_notifications_sos ON sos_notifications(sos_id)`,

  // A trusted contact who also uses SafePath. The sender never learns whether a
  // number has an account: the invitation is only visible to the invitee.
  `CREATE TABLE IF NOT EXISTS contact_links (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL UNIQUE REFERENCES trusted_contacts(id) ON DELETE CASCADE,
    sender_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    phone_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_contact_links_invitee ON contact_links(invitee_user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_contact_links_phone ON contact_links(phone_key, status)`,

  // Declines outlive the contact row, so re-adding the same number cannot be used
  // to keep re-sending invitations someone already refused.
  `CREATE TABLE IF NOT EXISTS contact_link_blocks (
    sender_user_id TEXT NOT NULL,
    phone_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (sender_user_id, phone_key)
  )`,

  // "I have seen this." One row per linked contact per SOS, shown to the sender.
  `CREATE TABLE IF NOT EXISTS sos_acks (
    id TEXT PRIMARY KEY,
    sos_id TEXT NOT NULL REFERENCES sos_sessions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (sos_id, user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_success_at TEXT,
    failures INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)`,

  `CREATE TABLE IF NOT EXISTS route_cache (
    cache_key TEXT PRIMARY KEY,
    city TEXT NOT NULL,
    time_of_day TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
];
