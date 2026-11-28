# Releasing SafePath for Android

Read the first section before choosing a wrapper: it decides whether SOS push still works.

## The wrapper decides whether push exists

| Wrapper | What it is | Push | Needs |
|---------|------------|------|-------|
| PWA (install from browser) | the app as it is today | works | HTTPS origin |
| TWA (Bubblewrap) | the deployed PWA in real Chrome | works | HTTPS origin + `assetlinks.json` |
| Capacitor | app assets inside an Android **WebView** | **does not work** | HTTPS API origin |

The Android WebView has no Push API and no service-worker push support. Wrapping this app in Capacitor
silently removes the notification that a linked contact depends on; SMS and the share link would still work,
but the push channel added for contact accounts would be dead. Restoring it means a native FCM plugin and a
second delivery path. That is why TWA is the recommended wrapper here.

**So the real prerequisite for an installable APK is hosting, not a build tool.** Both halves must be public
over HTTPS:

- web: the static output of `npm run build:web` (`apps/web/dist`)
- api: a Node 22.5+ process with a persistent disk for `data/safepath.sqlite` — not static hosting

Serve them on one origin (web proxying `/api`) or set `VITE_API_BASE` at build time and `SAFEPATH_PUBLIC_URL` /
`SAFEPATH_API_URL` on the server so feedback and callback URLs point at the public hosts.

## Option A — TWA (recommended)

```bash
npm run build:web
# deploy apps/web/dist to https://app.example.com, API at https://api.example.com

npm i -g @bubblewrap/cli
bubblewrap init --manifest https://app.example.com/manifest.webmanifest
bubblewrap build
```

Then serve `https://app.example.com/.well-known/assetlinks.json` containing the SHA-256 of the signing
certificate:

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "app.safepath.twa",
    "sha256_cert_fingerprints": ["AA:BB:…"]
  }
}]
```

Without that file Chrome shows a URL bar and the TWA is unverified. `bubblewrap build` needs a JDK (17+) and the
Android SDK; it downloads Gradle on first run.

## Option B — Capacitor (offline shell, no push)

```bash
npm i -w apps/web @capacitor/core @capacitor/android
npm i -D -w apps/web @capacitor/cli
cd apps/web && npx cap init SafePath app.safepath.mobile --web-dir dist
npx cap add android
VITE_API_BASE=https://api.example.com npm run build:web   # bake the API origin into the bundle
npx cap copy android
cd android && ./gradlew assembleDebug                      # app/build/outputs/apk/debug/
```

Debug builds are for testing only. A release build needs an upload keystore kept outside this repository:

```bash
keytool -genkeypair -v -keystore ~/safepath-upload.jks -alias safepath -keyalg RSA -keysize 2048 -validity 10000
```

Back that file up: losing it means the Play Store will not accept updates under the same identity.

## Before any build ships

1. `npm run release:check` passes with the API running (typecheck, 221 tests, web build, live pilot check).
2. `SAFEPATH_PUBLIC_URL` and `SAFEPATH_API_URL` are the public HTTPS origins, not localhost.
3. `NODE_ENV=production` (no dev sign-in codes), `AUTH_PEPPER` set, `SMS_ENABLED` configured or deliberately off.
4. The two-person run in `docs/phone-test.md` has been done on the target Android version, and a test alert was
   seen in the notification shade.
5. `versionName`/`versionCode` bumped together with the tag.
