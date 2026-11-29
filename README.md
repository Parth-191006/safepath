# SafePath

Safety-ranked navigation for women travelling alone. For any origin and destination SafePath returns
three routes — **Safest**, **Balanced**, **Fastest** — each with a 0–100 safety score, the extra time
versus the fastest route, a confidence level, and a plain-language reason such as
*"+6 min, 100% of the road is lit, 14 open shops nearby"*.

Pilot city: **Nashik, Maharashtra** (change the preset in `apps/api/src/city.ts`).

> Safety scores are estimates built from public map data and user reports. They are **not** a guarantee of
> safety. Scores are per street segment, never per neighbourhood, and are only comparable **between routes
> at the same time of day** — see [docs/scoring.md](docs/scoring.md).

**Jump to:** [Screens](#screens) · [Quick start](#quick-start) · [How it works](#how-it-works) ·
[Status](#status) · [API](#route-search) · [SOS and contacts](#sos-and-trusted-contacts) ·
[Accounts](#sign-in-and-shared-sos) · [HTTPS hosting](#host-it-over-https-and-check-it) ·
[Android](#releases-and-the-android-app) · [Data coverage](#data-coverage-what-nashiks-osm-actually-contains) ·
[Known limits](#known-approximations-in-this-step)

## Screens

| Screen | What it does |
| --- | --- |
| **Map** | Vector basemap in light or dark, origin and destination pins, up to three coloured route lines. Tap once to drop **From**, again for **To**; tap a card to bring its line forward. |
| **Search sheet** | From/To type-ahead, “Use my location”, and `Now` / `Evening` / `Late night`. Two example pairs load a real Nashik route in one tap, so a first visit is never a blank screen. |
| **Route cards** | Score out of 100 with a score bar, duration, extra minutes, confidence pill, plain-language reason, the “why” drivers line, warnings, and the always-visible disclaimer. |
| **First-run walkthrough** | Four steps — what a score means, how to set a route, how to read the options, what SOS does and does not do. Skippable, reopenable from the `?` button. |
| **Account** | Create account or sign in with a one-time code, the display name contacts see, invitations from people who added you, SOS alerts from them, the push switch, and sign out. |
| **SOS** | One tap alerts trusted contacts, shows a running timer and per-contact delivery, a share link, “I am safe” to end it, and a 112 call button that works without any contact. |
| **Share page** (`/share/<token>`) | What a trusted contact opens: active timer, last known position, map link and 112 — and nothing but “ended” once the SOS stops. |

The theme follows the phone's appearance setting on first launch, switches from the header, and is remembered
per device. The basemap changes with it instead of being a dimmed light map.

## Quick start

```bash
npm install
npm run migrate     # creates ./data/safepath.sqlite
npm run dev:api     # terminal 1 → http://localhost:4000
npm run dev:web     # terminal 2 → http://localhost:5173
```

Open <http://localhost:5173>. The walkthrough explains the app, and either example chip loads a Nashik route
immediately. Routes need ingested city data: this repository's `data/` already holds 42,135 Nashik segments;
a fresh clone runs `npm run ingest` first (below).

## How it works

One request, end to end: a start and a destination go in, three scored routes come out, and every number
carries the reason it was chosen and how much data stood behind it.

```
OSM via Overpass ──ingest──▶ segments + safe spots ─┐
incident JSON    ──import──▶ incidents             ─┼──▶ SQLite  data/safepath.sqlite
                                                    │
origin + destination ──▶ router ──▶ candidate ways ─┘
                            │  (ORS with a key, otherwise local Dijkstra)
                            ▼
              scoring engine  packages/scoring
              per-segment factors × weights for the time of day
                            │
                            ▼
     Safest / Balanced / Fastest + score, extra minutes, confidence, reason
                            │
                            ▼
          React + MapLibre UI: three coloured lines and three cards
```

**1. Ingest (offline, cached).** `npm run ingest` runs one Overpass query for the city bbox, splits each road
way into ~75 m segments, and derives the features the engine scores: `lit` tags and street lamps, open-POI
density, transit stops, distance to a main road, dead-end detection by OSM node id, and distance to the
nearest safe spot (police, hospital, pharmacy, fuel, 24×7 shop). The response is cached for 30 days and the
city's rows are replaced atomically. Where a signal is too sparse to be credible — POIs in Nashik are 0.21 per
road-km — it is stored as **unknown, not zero**, which lowers confidence instead of silently punishing 91% of
streets.

**2. Route (per request).** The router returns candidate walks: `openrouteservice` when `ORS_API_KEY` is set,
otherwise Dijkstra over the ingested graph at 1.25 m/s, with alternatives produced by making already-used
streets expensive. The response always states which router ran. Nodes within 15 m are merged and the
origin/destination snap to the nearest *connected* pair, because mapped ways often cross without sharing a
node; when the snap moves your walk by more than 75 m the response says so in `notes`.

**3. Score (pure functions).** `packages/scoring` has no I/O: segments in, factors and a 0–100 score out, with
weights that change by time of day (lighting and open shops matter more at 23:30 than at noon). A route's
ranking uses `effectiveScore`, which includes a detour penalty, so a very safe route that doubles your walk
does not win by default. Missing data moves a feature to neutral and drops `confidence`; it never counts as
unsafe. The three labels are a rule, not a guess: a route that is both safest and fastest is called
`alternative`, never "fastest", because a slower route must not be mislabelled.

**4. Explain.** Every route returns `score`, `effectiveScore`, `extraMinutes`, `confidence` + `level`, a
plain-language `reason` (*"+6 min, 100% of the road is lit, 14 open shops nearby"*), `warnings`, `drivers`
(which factors moved the number), the GeoJSON `geometry`, per-segment factors and the city-wide `disclaimer`.
The UI shows what drove the score and states missing data as missing.

**5. Time is the city's, not the browser's.** The `Now` / `Evening` / `Late night` chips pin a wall-clock time
in the city's zone, so a phone in another timezone still sees evening scores for an evening walk.

### The SOS path

```
tap SOS ─▶ POST /api/sos ─▶ per-device rate limit ─▶ an SOS already active? → 409, nothing resent
                               ├─▶ SMS to every trusted contact (Twilio), with the location and a share link
                               ├─▶ Web Push to contacts who linked their own account and accepted
                               └─▶ /share/<token>  bearer link, alive only while the SOS is active
           response.delivered = true only if a provider actually accepted a message
           cancel or expiry ─▶ last_lat / last_lon set to NULL
```

Delivery is never faked. With no SMS channel the API still records the session, answers `delivered: false`
with the reason, and the app says *“No alert reached anyone”* next to a `tel:112` button. Trusted contacts are
numbers held per account or per device; a contact who also uses SafePath is linked only after they accept an
invitation, and the sender is never told whether the number has an account.

## Status

| Area | State |
| --- | --- |
| Scoring engine, ingestion, routing | working; 42,135 Nashik segments, 292 safe spots, 221 tests |
| Web UI: map, themes, walkthrough, route cards | working; checked in headless Chrome in both themes at phone sizes |
| Accounts (create or sign in with a one-time code) | working; SMS delivery needs Twilio, dev mode echoes the code |
| SOS + trusted contacts + share links | working; delivery depends on a configured SMS/push channel |
| Android APK (Capacitor shell) | builds, installs, API origin baked in; see [Releases](#releases-and-the-android-app) |
| Real-phone run | **not done yet** — `docs/phone-test.md` is the run sheet |
| Hosted HTTPS origin | works through an [HTTPS tunnel](#host-it-over-https-and-check-it); a permanent host is not set up |
| Phases 2–3 (crowdsourced reports, offline routing) | not started |

## Requirements

- **Node.js ≥ 22.5** and npm. The API uses Node's built-in `node:sqlite`, so there is no native build step
  (`ExperimentalWarning` for `node:sqlite` on startup is expected).
- No API keys are required. The basemap and address search need internet access, but neither needs a key.

## Other commands

```bash
npm test            # 221 tests across the packages and apps
npm run typecheck   # strict TypeScript, every workspace
npm run demo        # scoring demo: day vs evening vs night (SAMPLE routes)
npm run pilot:check # live checks against a running API (11 pass, 2 skip here)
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
- **Themes**: light and dark, following the phone's appearance setting on first launch and switchable from the
  header. The choice is remembered and the basemap swaps style with it, so dark mode is a genuinely dark map
  rather than a dimmed light one.
- **First run**: a four-step walkthrough explains what a score means, how to set a route, how to read the
  options and what SOS does — and does not — do. It is skippable and reopenable from the `?` button.
- **Sign in / create account**: a one-time code to a phone number or email, plus the display name a trusted
  contact sees. There is no password to forget; outside production the server echoes the code in a panel that
  says it is development delivery.
- **Search**: type-ahead addresses via `GET /api/geocode` (see below), or “Use my location”, or tap the map —
  the first tap sets **From**, the next sets **To**.
- **Time**: `Now` / `Evening` (19:30 IST) / `Late night` (23:30 IST). The chips pin a wall-clock time in the
  **city's** zone, so scores change with the time of travel, not with your browser's clock.
- **Cards**: safety score used for ranking (`effectiveScore`, after the detour penalty), duration, `+X min`,
  confidence, a plain-language reason, a “why” line that states missing data as *missing* rather than zero,
  the detour/low-segment warnings, and the always-visible disclaimer.
- **PWA**: manifest + an app-shell service worker (production builds only). `/api` responses and map tiles are
  deliberately never cached — stale safety data is worse than none. The shell itself is network-first, so a new
  build is picked up on the next load, while content-hashed assets stay cache-first. Offline routing is Phase 3.

**Basemap** is OpenFreeMap vector tiles: no API key, sharp on a phone at any zoom, and two style documents so
the theme switch changes the map itself. `VITE_MAP_STYLE_LIGHT` / `VITE_MAP_STYLE_DARK` point at another
vector provider without touching code. OpenFreeMap is a free service built from OpenStreetMap data — a public
pilot should still check its terms or self-host tiles. Attribution stays on the map (top-left, clear of the
SOS button), and if a style fails to load the app says so under the map instead of showing a blank canvas that
looks like empty streets.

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

## Host it over HTTPS and check it

The API is a Node process with a SQLite file, so it cannot run on static hosting; the quickest honest way to
put the whole thing on an HTTPS origin is to serve the production build on one port and tunnel it.

```bash
npm run build:web                       # same-origin build: leave VITE_API_BASE empty
cd apps/web && npx vite preview --host 127.0.0.1 --port 4173
# in another terminal
cloudflared tunnel --url http://127.0.0.1:4173     # prints https://<random>.trycloudflare.com
```

`vite preview` serves `dist` and proxies `/api` to the API, so the tunnel is one origin: no CORS, no API base
URL. Put the printed origin in `.env` as `SAFEPATH_PUBLIC_URL`, restart the API, and share links, push and
Twilio callbacks all point somewhere a phone can actually reach. `preview.allowedHosts` is enabled in
`vite.config.ts` for exactly this — Vite otherwise answers 403 to an unknown Host header.

That origin is a **secure context**, which is what unlocks the browser-only features: service-worker push,
geolocation and installability all work over it and none of them do over plain `http://<lan-ip>`.

Check it, in order:

```bash
curl -s https://<random>.trycloudflare.com/api/health          # 200 + segment counts
curl -s -o /dev/null -w '%{http_code}\n' https://<random>.trycloudflare.com/share/abc   # 200 (the SPA route)
SAFEPATH_API_URL=https://<random>.trycloudflare.com npm run pilot:check                  # 11 pass, 2 skip
```

Then open the URL on a phone: sign in, run a route, send an SOS. A quick tunnel is temporary — its hostname
changes every restart, so it is for checking, not for a pilot. For a permanent origin, run the API on a host
with a persistent disk (Fly, Render, a VPS) and put the static build behind the same domain, then rebuild the
APK with `npm run android:apk -- https://api.example.com`.

## Releases and the Android app

```bash
npm run release:check   # typecheck + tests + web build + live pilot check; needs the API running
```

The app is a PWA and installs from any browser over HTTPS. The Android build is a **Capacitor shell** around
the same UI:

```bash
npm run android:apk -- http://<this-machine-lan-ip>:4000    # or an https:// origin
npm run android:apk -- https://api.example.com
```

That one command builds the web bundle with the API origin compiled in, fails if the origin is missing or did
not reach the bundle, copies it into the Android project, runs Gradle and writes
`SafePath-<version>-debug.apk` to the repository root. The JDK and SDK are picked up from `JAVA_HOME` /
`ANDROID_HOME`, falling back to the paths `docs/android-release.md` records.

The debug APK is attached to the GitHub release, not committed (`*.apk` is gitignored):
`https://github.com/Parth-191006/safepath/releases/latest`. The wrapper decides whether push survives — a TWA
runs the PWA in real Chrome and keeps Web Push, while a Capacitor build runs an Android WebView, which has no
Push API, so in that APK SOS reaches contacts by SMS and share link only. `docs/android-release.md` has both
wrapper paths, the asset-links requirement, signing and the release gates.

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
| `VITE_MAP_STYLE_LIGHT`, `VITE_MAP_STYLE_DARK` | OpenFreeMap `bright` / `dark` | Web basemap style documents (vector, no key) |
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
- The web bundle is ~1.35 MB (378 kB gzipped), almost all MapLibre. Acceptable on 4G, heavy on a low-end
  phone on 3G; lazy-loading the map screen or a lighter renderer is the fix if that matters for the pilot.
- The UI was checked in headless Chrome at 400×860 and 420×880 in both themes: the first-run walkthrough, the
  light and dark maps with route lines, the route cards and the account panel, with no console errors. It has
  not been tried on a physical phone or with the on-screen keyboard open. Only the pure formatting/time helpers
  have automated tests; there are no component or end-to-end tests.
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
apps/web/           React + Vite + MapLibre PWA: themed map, first-run walkthrough, search,
                    route cards, time-of-day chips, registration and SOS panels
data/               SQLite db (gitignored), Overpass cache (gitignored), SAMPLE incidents
docs/               scoring model, pilot checklist, phone-test run sheet, Android release notes
scripts/            androidApk.mjs (one-command APK build), pilotCheck, twilioTest, db-migrate
apps/web/android/   generated Capacitor project; not tracked except its config and manifest
```

Where the gaps are, and what to do next, is in [Known approximations](#known-approximations-in-this-step) and
[`docs/pilot-checklist.md`](docs/pilot-checklist.md). The shortest path to something real is a permanent HTTPS
origin, then the two-person run in `docs/phone-test.md`.
