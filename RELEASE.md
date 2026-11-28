# SafePath v0.1.0-pilot

Nashik pilot build. Not a production safety service: a score is an estimate from incomplete public data, and
the app says so everywhere it matters.

## What is in this build

- **Safety-ranked routes.** Three labelled options (safest / balanced / alternative) from a local graph over
  42k OSM segments, each with score, confidence, extra time and the reasons behind the number.
- **Map UI.** Search or tap the map, time-of-day chips that change the score, mobile-first sheet at 390 px.
- **Accounts.** Phone or email plus a six-digit code, hashed with a pepper, single use, 10-minute expiry,
  five attempts. Anonymous device identity still works and is adopted on sign-in.
- **One-tap SOS.** Alerts trusted contacts with a share link, fails loudly when nothing was delivered, and
  keeps updating the position while the tab is open.
- **Live sharing.** `/share/<token>` shows status and last position only while active; coordinates are deleted
  when the SOS ends or expires.
- **Linked contacts.** A contact who uses SafePath accepts an invitation on their own account, then sees the
  SOS and can answer "I've seen it", which the sender sees. Declines are remembered; removing a contact
  revokes access.
- **Push.** Web Push with VAPID to linked contacts, pruned dead endpoints, plus an in-app test alert for
  confirming the OS notification on a real phone.
- **Delivery truth.** SMS through Twilio with signature-verified status callbacks, so "sent" and "delivered"
  are different facts.

## Verify this build

```bash
npm install
npm test                 # 221 tests
npm run typecheck
npm run build:web
npm run dev:api &        # boot logs state whether SMS and push are configured
npm run pilot:check      # 11 live checks, 0 failures, 2 skipped (need a human/device)
```

## Known gaps

- No APK yet: there is no Android toolchain on the build machine and no public HTTPS origin for the web app
  and API. `docs/android-release.md` has the path (TWA recommended, because a Capacitor WebView would lose push).
- SMS and carrier callbacks are implemented and unit-tested but have never run against the live provider.
- The OS-level push notification has not been observed on a phone; the transport up to the push service is
  proven with real FCM delivery to Chrome.
- Share links are bearer secrets with no per-viewer revocation beyond ending the SOS.
- Location updates stop when the tab closes; there is no background geolocation yet.

## Licensing note

OSM data is ODbL; keep attribution. Incident samples in `data/sample/` are synthetic and labelled as such.
