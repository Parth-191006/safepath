# SafePath Phase 1 — pilot checklist

Use this before showing SafePath to anyone outside the team, and again before each pilot
round. Nothing here is optional because "it is only a pilot" — the app gives safety advice and
sends SOS alerts, so the failure modes are real.

## 1. Ethics and claims

- [ ] Review the scoring weights with local women's safety groups and record who reviewed them,
      when, and what changed. Weights live in `packages/scoring/src/config.ts` and are versioned.
- [ ] Every surface carries the disclaimer. Check the map sheet, each route card, the SOS panel, the
      share page and any SMS text. No screen may imply a guarantee of safety.
- [ ] The app must never say a place is "dangerous"; it scores **segments** and shows what drove the
      score. Re-read `docs/scoring.md` with the reviewer and confirm the wording.
- [ ] Confirm the emergency-services line: SafePath does not contact police or ambulance. 112 is
      offered everywhere an alert might fail.
- [ ] Decide what the pilot will measure, and write it down before launch (see §7).

## 2. Data and licensing

- [ ] OSM data is ODbL: attribution is visible on the map and in the README.
- [ ] `data/sample/incidents-nashik.sample.json` is clearly marked SAMPLE wherever it appears in
      results. Do not present sample incidents as local crime data.
- [ ] Re-run ingestion close to launch (`npm run ingest -- --city=nashik --refresh`) and record the
      coverage numbers in the README table.
- [ ] Confirm the pilot bbox in `apps/api/src/city.ts` is the area you intend to support.

## 3. Messaging and accounts

- [ ] Twilio (or another provider) account funded, sender registered for India (DLT/10DLC as
      applicable), and a test SMS received on at least two carriers.
- [ ] `SMS_ENABLED=true` and all three `TWILIO_*` values set **on the server**, never in the repo.
- [ ] `AUTH_PEPPER` set to a random value and stored with the deployment secrets. Changing it
      invalidates every sign-in code in flight.
- [ ] `NODE_ENV=production` so dev code echo is off; verify `POST /api/auth/request-code` no longer
      returns `devCode`.
- [ ] `SAFEPATH_PUBLIC_URL` set to the public HTTPS origin, so SMS share links point at the web app.
- [ ] `SAFEPATH_API_URL` set to the API's public HTTPS origin, and a carrier callback actually arrives
      (`delivered by carrier` appears in `sos_notifications.detail`). Twilio cannot reach localhost.
- [ ] `npm run twilio:test -- --to=<number>` prints `OK`, and `npm run pilot:check` exits 0.

## 4. Functional pass (on a real phone, mobile data, not office Wi-Fi)

- [ ] Route search by typing an address and by tapping the map; three routes appear and the cards
      show score, confidence, `+X min`, reason and disclaimer.
- [ ] Time chips change the scores (`Now` / `Evening` / `Late night`).
- [ ] Add a trusted contact, sign in, and confirm the device's contacts move to the account.
- [ ] One-tap SOS with location allowed: session starts, contacts receive the SMS with the share link.
- [ ] One-tap SOS with location **denied**: the alert still sends, and the message says the location is
      unavailable.
- [ ] Open the share link on a second phone: live status, last position, "Open in map", 112 button.
- [ ] "I am safe — end SOS": the share link immediately shows ended and no coordinates.
- [ ] Sign out: contacts stay on the account; the device keeps working anonymously.
- [ ] Add a contact who also uses SafePath on their own phone: they see the invitation in their account,
      accept it, and can then see the SOS. The sender is never shown whether the number had an account.
- [ ] With push configured, that contact gets a notification with the app closed; "I've seen it" appears on the
      sender's screen within 15 seconds. Test in a normal browser: some embedded or remote-desktop browsers
      deny notifications outright, and Windows can accept `showNotification` while recording nothing.
- [ ] On each phone, tap **Send a test alert to this phone** and see the notification arrive in the shade
      (iOS needs the app added to the Home Screen). Record the phone model, OS version and whether it appeared.
- [ ] Decline an invitation on the contact's phone, then re-add the number: no new invitation appears.
- [ ] Remove the contact on the sender's phone: their link stops working immediately.

## 5. Failure drills

- [ ] Aeroplane mode, then tap SOS: the app says no alert was sent and offers 112. No spinner forever.
- [ ] Provider down (`SMS_ENABLED=false` on a staging copy): same loud failure, `delivered:false`.
- [ ] Wrong sign-in code five times: locked out with a clear message; a new code works.
- [ ] Push permission denied on the contact's phone: the app explains it and SMS still goes out.
- [ ] Push keys missing on the server: the contact's panel says push is off instead of offering a dead button.
- [ ] Let an SOS expire (`SOS_TTL_MINUTES=1` on staging): status becomes expired, coordinates nulled.
- [ ] Open a share link after expiry: ended state, no location.
- [ ] Kill and restart the API mid-session: contacts and sessions survive; the graph warms again
      (~5 s on Nashik) before routes answer.

## 6. Privacy audit

- [ ] `npm run pilot:check` — the automated half of this list, including the two database audits below.
- [ ] `SELECT phone_key FROM contact_links` holds hashes, not numbers, and `push_subscriptions` holds only
      endpoints and keys — no names or locations.
- [ ] Database: `SELECT token_hash FROM auth_sessions` and `code_hash FROM otp_codes` — hashes only.
- [ ] Ended SOS rows have `last_lat`/`last_lon` NULL; check cancel and expiry paths.
- [ ] Server logs contain no phone numbers, no coordinates, no message bodies, no codes
      (except the deliberate dev-code warning outside production).
- [ ] `x-safepath-device` and bearer tokens never appear in URLs.
- [ ] Share links use HTTPS only and are treated as secrets: anyone with the link sees the location.
- [ ] Retention is written down and matches the code: OTP 10 min, sessions 30 days, SOS location
      deleted at end, delivery records kept without message content.

## 7. Accessibility and low-end devices

- [ ] Tap targets ≥ 44 px, contrast checked in sunlight, text readable at default size.
- [ ] Screen-reader pass on the route cards, SOS panel and share page.
- [ ] Load on a mid-range Android over 3G: the bundle is ~1.3 MB (366 kB gzipped) — record the
      time-to-map and decide whether lazy-loading MapLibre is required before the pilot.
- [ ] Battery: 20-second location updates during an active SOS are acceptable; confirm no background
      tracking when no SOS is running.

## 8. What to measure (and what not to claim)

Record: route searches per day, share of requests with a location, SOS count, delivery success rate,
time from tap to provider acceptance, contact sign-up completion, and crash-free sessions.

Do **not** report "incidents prevented", "safer streets" or any crime-reduction claim. The pilot
measures whether the product works and whether people find it usable.

## 9. Go / no-go

Ship the pilot only when all of these are true:

- [ ] SMS delivery succeeds end-to-end on at least two carriers.
- [ ] SOS with location denied still alerts and says so.
- [ ] Share link stops and clears coordinates when an SOS ends.
- [ ] The disclaimer is on every surface and the reviewer sign-off is recorded.
- [ ] There is a named person on call for the pilot window, with a written escalation path
      (including "call 112", which the app already says).

## Known gaps at the end of Phase 1

- No push notifications; delivery is SMS plus a share link.
- Email sign-in codes need an email provider; without one, only phone codes work outside development.
- Route scoring is only as good as OSM coverage: lighting is missing for almost every Nashik way, so
  scores cluster near the neutral band and confidence rarely exceeds "medium".
- No offline maps, no background location, no police/emergency integration.
- A share link is a bearer secret: whoever holds it can watch the location until the SOS ends.
