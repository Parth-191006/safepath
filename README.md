# SafePath

Safety-ranked navigation for women travelling alone. For any origin and destination SafePath returns
three routes — **Safest**, **Balanced**, **Fastest** — each with a 0–100 safety score, the extra time
versus the fastest route, a confidence level, and a plain-language reason such as
*"+6 min, 100% of the road is lit, 14 open shops nearby"*.

Pilot city: **Nashik, Maharashtra** (change the preset in `apps/api/src/city.ts`).

> Safety scores are estimates built from public map data and user reports. They are **not** a guarantee of
> safety. Scores are per street segment, never per neighbourhood, and are only comparable **between routes
> at the same time of day** — see [docs/scoring.md](docs/scoring.md).

## Status

| Phase | State |
| --- | --- |
| 1 · Step 1 — monorepo + scoring engine | ✅ done |
| 1 · Step 2 — API, data model, Nashik ingestion | ✅ done (this step) |
| 1 · Step 3 — 3-route API (`POST /api/routes`) | ✅ done (this step) |
| 1 · Step 4 — map UI + route cards (`apps/web`) | ✅ done (this step) |
| 1 · Step 5 — SOS + trusted contacts | ✅ done (this step) |
| 1 · Step 6 — accounts + live SOS share links | ✅ done (this step) |
| Next — pilot checklist review (`docs/pilot-checklist.md`) | ready for review |
| 2, 3 | not started — will ask before starting |

## Requirements

- **Node.js ≥ 22.5** and npm. The API uses Node's built-in `node:sqlite`, so there is no native build step
  (`ExperimentalWarning` for `node:sqlite` on startup is expected).
- No API keys are required for anything in this step.

## Run it

```bash
npm install
npm test          # 91 unit/integration tests
npm run typecheck # strict TypeScript, both workspaces
npm run demo      # scoring demo: day vs evening vs night (SAMPLE routes)
```

### API

```bash
npm run migrate    # create ./data/safepath.sqlite
npm run dev:api    # http://localhost:4000
```

```bash
curl http://localhost:4000/api/health
curl "http://localhost:4000/api/segments?bbox=19.99,73.78,20.00,73.80&limit=5"
```

`GET /api/health` → status, city, counts, last ingest time.
`GET /api/segments?bbox=s,w,n,e&limit=` → street segments with the features the scoring engine consumes
(capped at 5,000 rows; `truncated: true` when the cap was hit).

### Route search

```bash
curl -s -X POST http://localhost:4000/api/routes \
  -H 'content-type: application/json' \
  -d '{"origin":{"lat":19.9975,"lon":73.7898},"destination":{"lat":20.0010,"lon":73.7945},"at":"2026-11-13T20:30:00Z"}'
```

Returns up to three routes labelled `safest` / `balanced` / `fastest` — or `alternative` when one route is both
safest and fastest, because a slower route must never be labelled "fastest". Each route carries `score`,
`effectiveScore` (**what ranking uses — show this number in the UI**), confidence + level, duration,
`extraMinutes`, a plain-language `reason`, `warnings`, `drivers`, GeoJSON `geometry` and per-segment
factors, plus the city-wide `disclaimer`.

Request fields: `origin`, `destination` (both must be inside the city bbox), optional `at` (ISO timestamp
with offset; defaults to now), `profile` (ORS only), `alternatives` (2–3).

**Which router ran is always stated in the response** (`router`):

- `openrouteservice` when `ORS_API_KEY` is set — foot-walking directions with `alternative_routes`.
- `local-graph` otherwise — Dijkstra over the ingested segments at 1.25 m/s, with alternatives produced by
  making used streets expensive. No key needed, so the endpoint works out of the box.

Status codes: 400 invalid body/JSON, 422 outside the pilot city, 503 no ingested data, 404 no connected
route, 502 ORS failure (a configured router never silently degrades to the local one).

**Graph repair, measured on Nashik.** The graph built from shared OSM node ids has **8,715 components**
(largest 15% of nodes) because mapped ways often cross without a shared node. The API merges nodes within
**15 m** (→ 3,026 components, largest 72%) and snaps origin/destination to the nearest *pair of nodes in the
same component* (600 m, then 1.2 km), since the nearest node is often a disconnected stub. When snapping
moves the walk by more than 75 m, the response says so in `notes`.

Expect the graphs to be blunt: a 600 m trip can come back as 15 minutes if the direct lane is unmapped, and
the "safest" route is often also the fastest because lighting and POI signals are still largely unknown.
That is a statement about data coverage, not about safety — the disclaimer and confidence level say so.

## Web app (map UI)

```bash
npm run dev:api   # terminal 1 — http://localhost:4000
npm run dev:web   # terminal 2 — http://localhost:5173
```

The dev server proxies `/api` to the API, so the browser only ever talks to one origin (no CORS, no API
base URL to configure). `apps/web` is React + Vite + MapLibre GL:

- **Map**: Nashik centred, origin/destination markers, three colour-coded polylines (green = safest,
  amber = balanced, blue = fastest, grey = alternative). Tapping a card thickens that line.
- **Search**: type-ahead addresses via `GET /api/geocode` (see below), or “Use my location”, or tap the map —
  the first tap sets **From**, the next sets **To**.
- **Time**: `Now` / `Evening` (19:30 IST) / `Late night` (23:30 IST). The chips pin a wall-clock time in the
  **city's** zone, so scores change with the time of travel, not with your browser's clock.
- **Cards**: safety score used for ranking (`effectiveScore`, after the detour penalty), duration, `+X min`,
  confidence, a plain-language reason, a “why” line that states missing data as *missing* rather than zero,
  the detour/low-segment warnings, and the always-visible disclaimer.
- **PWA**: manifest + an app-shell service worker (production builds only). `/api` responses and map tiles are
  deliberately never cached — stale safety data is worse than none. Offline routing is Phase 3.

**Map tiles** default to OpenStreetMap's raster tiles (`tile.openstreetmap.org`), which is fine for local work
and a small pilot but not for production traffic — their tile policy forbids heavy use. Set `VITE_TILE_URL`
to a provider you have an agreement with before any real launch, or switch the style to vector tiles.

**Address search** is proxied through `GET /api/geocode?q=` for four reasons: one origin, no provider key in
the browser, a 10-minute in-memory cache, and a per-IP limit of 30 searches/minute. The default provider is
Photon (OSM-based, no key); override with `PHOTON_ENDPOINT`. Search text is not logged, and the browser never
contacts the geocoder directly, so the user's IP is not shared with it.

Status codes: 400 query under 2 characters, 429 rate limited, 502 provider unavailable.

## SOS and trusted contacts

One tap on the floating **SOS** button alerts every trusted contact with the user's last location. The panel
also manages the contact list, shows the running session with an elapsed timer, and ends it.

| Endpoint | Purpose |
| --- | --- |
| `GET/POST /api/contacts`, `DELETE /api/contacts/:id` | Up to 10 numbers per device, validated and de-duplicated |
| `POST /api/sos` | Starts an SOS, alerts every contact, returns `delivered` + per-contact results |
| `GET /api/sos/active`, `GET /api/sos/:id` | Current or last session (owner only) |
| `POST /api/sos/:id/cancel` | Ends it now and **deletes the stored coordinates** |

**Delivery is never faked.** `POST /api/sos` returns `delivered: true` only when at least one provider
accepted a message. With no channel configured it still records the session, returns `delivered: false`, and
the app shows *“No alert reached anyone”* with a `tel:112` button. SMS is off in this environment, so that is
exactly the state you will see here.

**Identity is either a signed-in account or a device token.** Signed in, the app sends
`Authorization: Bearer <token>` (30-day session, stored hashed, revocable). Signed out, it falls back to a
random device token in `localStorage` sent as `x-safepath-device`, of which the server stores only the SHA-256.
Both resolve to the same `users` row, so contacts and SOS work either way; signing in moves the device's pilot
contacts onto the account. The device token alone is **not authentication** — anyone holding it can act as that
device — which is why accounts exist.

**Retention.** A session is active for `SOS_TTL_MINUTES` (60), then expires by itself; cancelling or expiring
sets `last_lat`/`last_lon` to NULL, so an ended SOS leaves no location trail. The per-contact delivery record
(status, time, channel) is kept — never the message body.

**Limits.** 3 SOS per device per hour (`SOS_MAX_PER_HOUR`), 10 contacts per device, 30 contact writes/minute.
A second SOS while one is already active returns 409 instead of quietly sending again.

### Turning on SMS (Twilio)

```bash
SMS_ENABLED=true
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=+91...
```

All four are required; anything less falls back to the “not configured” notifier, which fails loudly. The
server logs at boot whether alerts can actually be delivered. Messages say plainly that this is a pilot and
tell the contact to call 112 if someone may be in danger. Message bodies and recipient numbers are not logged.

Check it against the real provider (sends one SMS, prints only the outcome and message id):

```bash
npm run twilio:test -- --to=+919876543210
```

#### Delivery confirmations

Sending is not the same as arriving. Each message is created with a `StatusCallback`, and
`POST /api/webhooks/twilio/status` records what the carrier says:

```bash
SAFEPATH_API_URL=https://api.example.com   # public HTTPS origin of the API
```

- Every callback is signature-verified (`X-Twilio-Signature`, HMAC-SHA1 over the URL and form fields). With no
  `TWILIO_AUTH_TOKEN` the endpoint answers 503 rather than accepting statuses it cannot verify, and a forged
  callback gets 403.
- `delivered` is written to the notification row as `delivered by carrier`; `failed` and `undelivered` flip it
  to `failed` with the carrier's reason, so the app stops implying the alert arrived.
- Unknown message ids and intermediate statuses (`queued`, `sending`) are acknowledged and ignored, which is
  what Twilio expects.

The callback URL comes from `SAFEPATH_API_URL` (falling back to `SAFEPATH_PUBLIC_URL` when app and API share
an origin). Twilio cannot reach `localhost`, so testing callbacks needs a tunnel or a staging host.

## Sign-in and shared SOS

Accounts make trusted contacts survive a cleared browser and work on a second phone.

```bash
curl -s -X POST localhost:4000/api/auth/request-code -H 'content-type: application/json' \
  -d '{"identifier":"+919876543210"}'
# 202 { "delivery": "dev", "devCode": "123456", "expiresAt": "…" }   (dev delivery only)

curl -s -X POST localhost:4000/api/auth/verify -H 'content-type: application/json' \
  -d '{"identifier":"+919876543210","code":"123456"}'
# { "token": "…", "expiresAt": "…", "adoptedContacts": 0, "user": { … } }
```

Send `Authorization: Bearer <token>`; the device header remains the anonymous fallback, and signing in on a
browser that already has pilot contacts moves them to the account (deduplicated by number).

Codes are six digits, expire in 10 minutes, allow five attempts, are single-use and stored only as an HMAC
(`AUTH_PEPPER`). Delivery is explicit: SMS when configured; outside production the code is echoed back as
`devCode` and printed in the server log, **because there is no email provider yet**. In production with no SMS
channel the endpoint returns 502 and says so rather than pretending to have sent a code. Too many requests
are rate-limited (5 per identifier per 10 minutes, 20 per IP per hour).

### Live SOS sharing

`POST /api/sos` returns `shareToken`, `sharePath` and `shareUrl`, and the same link is included in the SMS.
Anyone holding it can open `/share/<token>`, which returns:

```json
{ "status": "active", "active": true, "lastFixAt": "…", "location": { "lat": 19.9975, "lon": 73.7898 } }
```

The share page shows a running timer, the last position, an “Open in map” link and 112, polling every 10
seconds. The phone pushes a new position every 20 seconds while the SOS is active
(`POST /api/sos/:id/location`, throttled server-side to one per 5 seconds). After cancel or expiry the row's
coordinates are already NULL, so the link reports `location: null` and sharing stops with the session.

A share link is a bearer secret: anyone who has it can watch until the SOS ends, which is exactly why it is
shared deliberately and expires.

### Linked contacts and push alerts

A trusted contact who also uses SafePath can be linked to you. Adding a number creates a quiet invitation —
the sender is **never** told whether that number has an account, because that would leak who uses a safety app.

The contact sees it only in their own signed-in panel:

```bash
GET  /api/contact-links                 # their pending invitations
POST /api/contact-links/:id/accept     # consent: only now can they see your SOS
POST /api/contact-links/:id/decline    # remembered: re-adding the number does not invite again
GET  /api/contact-sos                   # active SOS from senders they accepted
POST /api/contact-sos/:sosId/ack        # "I've seen it" — the sender sees this
PATCH /api/auth/profile                 # display name contacts see instead of a masked number
```

Accepting is the only thing that grants access. Removing a contact revokes the link immediately. Snooping is
not possible for anyone else: acknowledging requires an accepted link with the sender, otherwise 404.

With VAPID keys configured, linked contacts also get a Web Push notification when an SOS starts:

```bash
npx web-push generate-vapid-keys      # put the keys in .env as VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
```

Push is additive, never the only channel: SMS and the share link already went out, a device without a
subscription is reported as `skipped`, and an expired endpoint is deleted rather than retried forever. With no
keys the app says so and the button is not offered.

The browser side is `apps/web/public/sw.js` (push + notification click opens the share page) and
`apps/web/src/contactsClient.ts`; the panel lives in `ContactAlerts` inside the account sheet. The worker
registers in production always, and in development only when the server reports push as enabled — a dev worker
in front of Vite's module graph is otherwise all cost, so `sw.js` never caches `/src/`, `/@`, or itself.

Verified locally end to end with system Chrome (not the embedded preview browser, which denies
notifications): a subscription on `fcm.googleapis.com` stored with `201`, an SOS sent from a second account,
and the worker received exactly `{ title: "Asha R. sent an SOS", url: "/share/…" }`. The worker also
`postMessage`s the payload to open tabs, which refreshes the alert list and keeps an arrival observable on
machines whose notification platform is missing (here `showNotification` resolves and records nothing).

#### Confirming the notification on a real phone

The server can already reach the phone; only the OS notification itself needs a human. With alerts on, the
account panel offers **Send a test alert to this phone** (`POST /api/push/test`, max 5/hour), which sends a real
push to every device subscribed to the account and reports how many the push service accepted.

A phone needs an HTTPS origin, because service workers are not available on plain HTTP:

```bash
npx localtunnel --port 5173          # or: cloudflared tunnel --url http://localhost:5173
# put that https:// origin in SAFEPATH_PUBLIC_URL, restart the API, then open it on the phone
```

Then on the phone: sign in, open the account panel, turn on alerts, accept the notification prompt, and tap the
test button. What confirms it is a notification appearing in the phone's shade / Notification Center — not just
the green "sent" count. iOS only allows Web Push for a site added to the Home Screen (16.4+); Android Chrome
works directly. If nothing arrives: check the OS-level permission for the browser, Do Not Disturb, battery
saving, and that `push_subscriptions` has a row for that account.

## Releases and the Android app

```bash
npm run release:check   # typecheck + tests + web build + live pilot check; needs the API running
```

The app is a PWA and installs from any browser over HTTPS. A store APK needs hosting before it can be built
meaningfully — both halves must be public — and the wrapper decides whether push survives: a TWA runs the
PWA in real Chrome and keeps Web Push, while a Capacitor build puts it in an Android WebView, which has no
Push API. `docs/android-release.md` has both paths, the asset-links requirement, signing and the release gates.

## Docs

- `docs/pilot-checklist.md` — the full pre-pilot audit, with the automated half runnable via `npm run pilot:check`.
- `docs/phone-test.md` — a 12-step two-person run sheet for testing on real phones, including when to stop.
- `docs/scoring.md` — the weights, the features and what the score does and does not mean.

## Automated pilot check

```bash
npm run pilot:check      # needs the API running; reads the SQLite file for the privacy checks
```

Runs the machine-checkable half of `docs/pilot-checklist.md` against a live API: health and data, three
labelled routes with a disclaimer, rejection of malformed and out-of-area requests, identity enforcement on
contacts, SOS refusing to alert with no trusted contact, honest `delivered` reporting, `no-store` headers, the
share link exposing a location only while active and nothing personal, sign-in through to logout, plus two
database audits (hashed secrets, no coordinates on ended sessions). Each line prints PASS, FAIL or SKIP with
the reason; it exits non-zero if anything fails. Checks that need a real phone, a carrier or a human reviewer
are SKIP, never PASS.

## Ingest city data (OSM → segments)

```bash
npm run ingest -- --city=nashik              # first run fetches Overpass and caches it
npm run ingest -- --city=nashik --refresh    # ignore the cache
npm run ingest -- --city=nashik --dry-run    # transform only, write nothing
npm run ingest -- --bbox=19.99,73.78,20.00,73.80 --max-ways=200   # quick smoke test
```

What it does: one Overpass query for the city bbox → roads split into ~75 m segments → per-segment
lighting, lamp density, open-POI density, transit, incident-free isolation proxies, distance to a main road,
dead-end detection, and nearest safe spot → safe spots collected → the city's rows replaced atomically.

- **Cached, never per request.** Responses land in `data/cache/overpass/<city>-<bbox>.json` with a 30-day TTL
  (`OVERPASS_CACHE_TTL_DAYS`). If Overpass fails, the stale cache is used and the run says so.
- Overpass has a usage policy: for repeated or bulk runs, point `OVERPASS_ENDPOINT` at your own instance.
- `--bbox` is for smoke tests only: it writes a deliberately partial city dataset.

## Import incident points

```bash
npm run ingest:incidents -- --file=data/sample/incidents-nashik.sample.json
```

The importer accepts one source-agnostic JSON shape so real NCRB / police / verified-news data can replace
samples without code changes:

```json
{ "city": "nashik", "provenance": "where this came from, in words",
  "points": [{ "id": "...", "kind": "harassment", "severity": 0.0, "lat": 0, "lon": 0,
               "occurredAt": "2026-10-01T20:15:00Z", "source": "sample|official|crowd",
               "verified": false, "note": "..." }] }
```

Validation rejects out-of-range severity/coordinates, unknown sources, points outside the city bbox, and a
missing `provenance`. Upserts are by id, so re-imports are safe and sources coexist.
`data/sample/incidents-nashik.sample.json` is **synthetic sample data**, priced by the engine as weak
evidence (confidence 0.3) — it is not a neighbourhood risk ranking.

## Data model (SQLite)

| Table | Purpose |
| --- | --- |
| `segments` | ~50–100 m street chunks + the raw features the engine scores. Written by ingestion. |
| `safe_spots` | Police, hospitals, pharmacies, fuel, 24×7 shops. Written by ingestion. |
| `incidents` | Occurred incidents with `severity`, `occurred_at`, `source`, `verified`. Import CLI or future police feeds. |
| `users`, `trusted_contacts` | Accounts and the contacts SOS may alert (Step 5). |
| `reports` | Crowdsourced reports with `status` and `independent_reporters` for the anti-abuse threshold (Phase 2). |
| `trips` | A trip with an opt-in `share_token`, status and check-in deadline (Step 5). |
| `sos_sessions` | One active SOS, with `expires_at` so sharing dies on its own. |
| `route_cache` | Scored route responses keyed by city + time of day, so repeat searches skip routing/re-scoring. |

Segments store geometry (JSON) and a centroid so the map can draw them; `bbox` queries use the centroid
index. PostGIS can replace this repository without touching the scoring engine.

## Environment

Copy `.env.example` to `.env` (never commit it). Every variable has a working default, so a bare clone runs.

| Variable | Default | Used for |
| --- | --- | --- |
| `PORT` | `4000` | API port |
| `SAFEPATH_CITY` | `nashik` | Pilot city preset |
| `SAFEPATH_DB_PATH` | `./data/safepath.sqlite` | SQLite file |
| `OVERPASS_ENDPOINT` | public Overpass | OSM ingestion |
| `OVERPASS_CACHE_TTL_DAYS` | `30` | Cache freshness |
| `ORS_API_KEY` | empty | Routing (Step 3) — get a free key at openrouteservice.org |
| `VITE_TILE_URL` | OSM raster tiles | Web basemap (use a provider with an agreement for traffic) |
| `PHOTON_ENDPOINT` | `https://photon.komoot.io/api` | Address-search provider behind `/api/geocode` |
| `VITE_API_BASE` | empty (same origin) | Only when the web app is served from a different origin; baked into the Android build′s bundle |
| `CORS_ALLOWED_ORIGINS` | empty (localhost origins already allowed) | Extra browser origins that may call the API, needed only for the Android WebView build |
| `SAFEPATH_PUBLIC_URL` | request host | Public web origin used in alert/share links |
| `AUTH_PEPPER` | random per boot | HMAC pepper for sign-in codes (set it, or codes die on restart) |
| `SAFEPATH_DEV_CODES` | `true` outside production | Echo sign-in codes in API responses |
| `SOS_TTL_MINUTES` | `60` | How long an SOS stays active before it expires |
| `SOS_MAX_PER_HOUR` | `3` | SOS alerts per device per hour |
| `SMS_ENABLED`, `TWILIO_*` | off/empty | SOS SMS delivery; off means the app says nothing was sent |

## Data coverage: what Nashik's OSM actually contains

Measured on the first full ingest (2026-11-13, bbox 19.93–20.06 / 73.72–73.87):

| Signal | Reality | Consequence |
| --- | --- | --- |
| Road network | 13,280 ways → **42,135 segments**, 2,669 km | good coverage |
| `lit` tag | **2 of 13,280 ways** | lighting is neutral (50) with low confidence almost everywhere |
| Street lamps (`highway=lamp`) | **0 nodes** | no lamp-density fallback exists |
| POIs (shops/amenities) | 553 → **0.21 per road-km** | too sparse to read as "no shops" |
| Safe spots | 292 (243 hospitals, 27 fuel, 13 pharmacy, **7 police**, 2 shops 24×7) | usable; police clearly under-mapped |
| Incidents | 10 SAMPLE points | engine prices them as weak evidence |

Two decisions follow from this, both enforced in code and covered by tests:

1. **POI sparsity gate** — below `minPoiPerRoadKm` (default 1) the city's POI mapping is not credible, so
   POI features are stored as `NULL` (unknown) instead of 0. The score stays neutral and confidence drops,
   which is the honest outcome; otherwise 91% of streets would be punished for OSM's missing shops.
2. **Dead ends use OSM node ids**, not shared endpoint coordinates. The first coordinate-only pass flagged
   **55% of segments** as dead ends (a street joining another mid-way looks unconnected); node-id
   connectivity leaves only genuine stubs.

The practical reading: **lighting is the missing pillar of this pilot.** With no lamps and no `lit` tags,
night-time weights lean on a signal we cannot see. Options, in order of value: municipal street-light
inventories, crowdsourced "this light works / is broken" reports (Phase 2), satellite or street-level imagery
classification. Until one lands, night scores rest on incidents, isolation and safe spots — and the UI must
show Low confidence rather than a confident number.

## Known approximations in this step

- POI, lamp and transit proximity is measured from each segment's **midpoint**, not the whole stretch.
- OSM `opening_hours` are stored but **not yet parsed**: POI counts do not know whether a shop is open right
  now. This is the single biggest scoring upgrade available.
- Hospital/police polygons are reduced to their vertex centroid; only nodes and a few polygon kinds are used.
- Distance-to-main-road uses `primary`/`secondary` only (`tertiary` is configurable in
  `DEFAULT_TRANSFORM_OPTIONS`).
- Incidents are joined at request time (150 m radius, decay against the trip clock); with only 10 SAMPLE
  points city-wide, incident-driven differences are illustrative, not evidence.
- The local router ignores one-way rules, turn restrictions and footpath preferences, and may shift the
  start/end of a walk by up to 600 m to reach a mapped street.
- ORS is implemented per its documented GeoJSON API and covered by tests against a fake transport, but it was
  **not exercised against the live service** here (no `ORS_API_KEY` in this environment).
- No route cache yet: the `route_cache` table exists but is unused, so repeat searches re-score and (if
  configured) re-bill ORS. Add a cache before any public pilot.
- The routing graph is built at boot and held in memory (~5 s, 42k segments); a re-ingest mid-run needs a
  server restart to be picked up.
- The web bundle is ~1.3 MB (366 kB gzipped), almost all MapLibre. Acceptable on 4G, heavy on a low-end phone
  on 3G; lazy-loading the map screen or a lighter renderer is the fix if that matters for the pilot.
- The UI has been reviewed at 390×844 and at 1280×900 (layout, tap targets, map controls, sheet scrolling);
  it has not been tried on a physical phone or with an on-screen keyboard open. Only the pure formatting/time
  helpers have automated tests; there are no component or end-to-end tests.
- Address search depends on a third-party geocoder being reachable; when it is down, typed search fails and
  the map-tap / “Use my location” paths still work.
- SOS delivery is implemented against Twilio's documented API and tested with a fake transport, but it has
  **not been exercised against the live provider** here (no credentials). With SMS off, the button correctly
  reports that no alert was sent — that is the current pilot state, not a bug.
- Sign-in works, but email codes have no provider: outside development only phone numbers can receive a code.
  The dev echo (`devCode`) must stay off in production, and `AUTH_PEPPER` unset means codes stop working on
  restart (the server warns at boot).
- A share link is a bearer secret. Anyone who receives it can watch the location until the SOS ends; there is no
  per-viewer revocation beyond ending the SOS.
- Clearing site data while signed out loses that device's contacts; signing in avoids this.
- Location updates while an SOS is active only happen while the app is open: the tab pushes a fix every
  20 seconds. A backgrounded or closed tab stops updating, and there is no native background location yet.
  Session expiry is enforced lazily (on the next read), not by a background job.
- Carrier delivery callbacks (`/api/webhooks/twilio/status`) are unit-tested and were exercised against a
  local server with a computed signature, but no real carrier callback has arrived here. They also need a
  public HTTPS origin (tunnel or staging host) — Twilio cannot reach `localhost`.
- Web Push is implemented for contacts who accepted a link on their own account, and exercised only with a
  fake sender: no notification has been delivered through a real push service here. Without VAPID keys the
  channel is off and the app says so. A contact who never accepts, or who has no subscription, still gets SMS.
- Link matching is by phone digits. `+91 98765 43210` and `919876543210` match; a number saved with a different
  country code will not, and a contact whose account uses email only cannot be linked.
- Accounts exist (phone or email plus a one-time code); every endpoint that stores personal data is scoped
  to the resolved identity. Message bodies, codes and raw tokens are never logged.
- `node:sqlite` is synchronous and single-process: fine for a pilot, not for horizontal scaling.

## Limitations and ethics (short)

- A score is an **estimate from incomplete public data**, not a prediction of crime. Every route carries a
  confidence level derived from data coverage, and the UI must always show it.
- Weights encode judgement. They live in one config file, are versioned, and should be reviewed with local
  women's-safety groups before a public pilot.
- Scores are per **segment**, never per neighbourhood, and the UI shows what drove a score — so an area is
  never labelled "dangerous" as a whole.
- Missing data moves a score to neutral and **lowers confidence**; it never silently counts as unsafe.
- Seeded/sample incidents are labelled and weighted below official data. Crowdsourced reports only affect a
  segment past a threshold of independent reports (anti-abuse design, Phase 2).
- Location is sensitive: Phase 1 shares it only on explicit opt-in, with sessions that expire.

## Layout

```
packages/scoring/   pure scoring engine (config, factors, segment/route scoring, ranking, tests)
apps/api/           Express API, SQLite schema + repositories, Overpass ingestion, incident importer,
                    routing (Post /api/routes) and the address-search proxy
docs/               scoring model notes
apps/web/           React + Vite + MapLibre PWA: map, search, route cards, time-of-day chips
data/               SQLite db (gitignored), Overpass cache (gitignored), SAMPLE incidents
docs/scoring.md     weights, rationale, tuning
```

Next step's first move: the SOS path — a one-tap button that posts a location to `POST /api/sos`, writes an
`sos_sessions` row, and notifies trusted contacts through a provider that fails loudly when it cannot deliver.
