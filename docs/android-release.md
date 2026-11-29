# Releasing SafePath for Android

## A debug APK already exists — read this part first

`SafePath-0.1.0-debug.apk` in the repository root is a real, installable build (package `app.safepath.mobile`,
versionName `0.1.0`, target SDK 36, signed with the standard Android debug key). It is the Capacitor wrapper,
which means:

- **SMS, the share link, accounts, routes and linked contacts all work.**
- **Web Push does not.** The Android WebView has no Push API, so the in-app "notify my contacts" channel is
  dead in this build; the SMS channel and the share link still reach a contact. Only a PWA or a TWA keeps push.
- **The API origin is baked in:** `https://nuts-fitting-postage-widespread.trycloudflare.com`, the HTTPS tunnel
  in front of `vite preview` + the API. The phone needs internet, not the same Wi-Fi, but the tunnel hostname is
  temporary: when it changes, rebuild with `npm run android:apk -- <new-origin>`. If the server is unreachable
  the app says so in a red banner at the top of the sheet instead of failing one request at a time.
- **UI is themed**: light and dark, following the phone's setting, switchable from the header; the first launch
  shows the four-step walkthrough, and the header stays visible while the results scroll.
- **Updates apply**: the app shell is fetched network-first, so a rebuilt APK or deploy is not masked by the old
  copy in the service-worker cache.

**Download it from GitHub:** `https://github.com/Parth-191006/safepath/releases/latest` — the APK is attached to the
release, not committed to the repository (`*.apk` is gitignored on purpose; a 4.6 MB binary on every rebuild
would bloat the history). The repository is public, so the link works without signing in: open it on the phone,
tap `SafePath-0.1.0-debug.apk`, and allow "install unknown apps" for the browser. Direct file link:
`https://github.com/Parth-191006/safepath/releases/download/v0.1.0-debug/SafePath-0.1.0-debug.apk`
(SHA-256 `2fb2baa62595300dfe3e9238abc2c8d95a21007448f1c116c1f6b53fb3bd0d65`). The build declares
`ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION`; without them Android refuses the WebView's location and
an SOS goes out saying no location was available.

Install it over USB (Developer options → USB debugging on):

```bash
"$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe" install -r SafePath-0.1.0-debug.apk
```

Or copy the file to the phone and open it, allowing "install unknown apps" for that file manager.

### Rebuild after the Wi-Fi address or API origin changes

The API base is compiled into the JS bundle, so a different address needs a rebuild, not a setting. One
command does the whole thing:

```bash
npm run android:apk -- http://<this-machine-wifi-ip>:4000
```

It builds the web bundle with that origin compiled in, checks the origin really landed in the bundle, copies it
into the Android project, runs Gradle and writes `SafePath-<versionName>-debug.apk` to the repository root. It
refuses to build without an origin: `npm run android:apk` alone exits 1 with the usage line rather than shipping
an APK that cannot reach the API. `VITE_API_BASE` is accepted as an alternative way to pass it. JDK and SDK are
taken from `JAVA_HOME` / `ANDROID_HOME`, falling back to the paths below.

Raw steps, if you need them:

```bash
export JAVA_HOME="$LOCALAPPDATA/SafePathBuild/jdk21"
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export VITE_API_BASE="http://<this-machine-wifi-ip>:4000"
npm run build:web && (cd apps/web && npx cap copy android)
(cd apps/web/android && ./gradlew assembleDebug)
# → apps/web/android/app/build/outputs/apk/debug/app-debug.apk
```

`docs/` also records the toolchain this used: Temurin JDK 21 in `%LOCALAPPDATA%\SafePathBuild\jdk21` and the
Android SDK (platform 36, build-tools 36.0.0, platform-tools) in `%LOCALAPPDATA%\Android\Sdk`.

### Why this is not yet a release build

A release APK needs an upload keystore outside the repository, a version code strategy, and — for push — a
hosted HTTPS origin plus a TWA wrapper (the sections below). A debug APK is for testing on your own phone.

## Choosing a wrapper

Read this section before choosing a wrapper: it decides whether SOS push still works.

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

## Option B — Capacitor (offline shell, no push) — this is what the current APK uses

Already wired in `apps/web/capacitor.config.ts` (`appId app.safepath.mobile`, `webDir dist`, `androidScheme http`
so the WebView can call a plain-HTTP LAN API, and `usesCleartextTraffic` in the manifest for the same reason).
Rebuild with:

```bash
VITE_API_BASE=https://api.example.com npm run build:web   # bake the API origin into the bundle
cd apps/web && npx cap copy android
cd android && ./gradlew assembleDebug                      # app/build/outputs/apk/debug/
```

The API allows the WebView's `http://localhost` origin through CORS; additional origins go in
`CORS_ALLOWED_ORIGINS`.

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
