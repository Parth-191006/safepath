#!/usr/bin/env node
/**
 * Build an installable debug APK of the Capacitor shell in one command.
 *
 * The API origin is compiled into the JS bundle (`VITE_API_BASE`), so it cannot
 * be a runtime setting — it has to be supplied here, every time:
 *
 *   npm run android:apk -- http://192.168.0.101:4000
 *   VITE_API_BASE=https://api.example.com npm run android:apk
 *
 * There is deliberately no default. A build that silently points nowhere looks
 * like it worked and then fails on the phone, so this script stops instead.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = join(repoRoot, 'apps', 'web');
const androidDir = join(webDir, 'android');

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function note(message) {
  console.log(`\n▸ ${message}`);
}

// ---------------------------------------------------------------- the origin
const rawOrigin = (process.argv[2] ?? process.env.VITE_API_BASE ?? '').trim();

if (rawOrigin === '') {
  fail(
    'No API origin given. The APK compiles the API origin into its bundle, so this build needs one:\n\n' +
      '    npm run android:apk -- http://<this-machine-lan-ip>:4000\n\n' +
      'or export VITE_API_BASE before running it.\n' +
      'Find this machine’s LAN address with `ipconfig`; the phone must be able to reach it.',
  );
}

let origin;
try {
  origin = new URL(rawOrigin);
} catch {
  fail(`"${rawOrigin}" is not a URL. Expected something like http://192.168.0.101:4000`);
}

if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
  fail(`"${rawOrigin}" must use http:// or https:// — the WebView will not call anything else.`);
}
if (origin.pathname !== '/' || origin.search !== '' || origin.hash !== '') {
  fail(
    `"${rawOrigin}" must be an origin only (scheme, host, port) — no path, query or fragment.\n` +
      'The client appends /api/... itself.',
  );
}

// Normalise: no trailing slash, so the bundle never ends up with a double slash.
const apiBase = origin.origin.replace(/\/+$/, '');
console.log(`API origin baked into this build: ${apiBase}`);

// ------------------------------------------------------------- the toolchain
// Fall back to the toolchain this repo installed, so the command works in a
// plain shell without exporting anything first.
const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
const defaultJdk = join(localAppData, 'SafePathBuild', 'jdk21');
const defaultSdk = join(localAppData, 'Android', 'Sdk');

const env = { ...process.env, VITE_API_BASE: apiBase };

if (!env.JAVA_HOME) {
  if (!existsSync(defaultJdk)) {
    fail(
      `JAVA_HOME is not set and no JDK was found at ${defaultJdk}.\n` +
        'Install a JDK 21 (see docs/android-release.md) or export JAVA_HOME yourself.',
    );
  }
  env.JAVA_HOME = defaultJdk;
}
if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
  if (!existsSync(defaultSdk)) {
    fail(
      `ANDROID_HOME is not set and no SDK was found at ${defaultSdk}.\n` +
        'Install the Android SDK (see docs/android-release.md) or export ANDROID_HOME yourself.',
    );
  }
  env.ANDROID_HOME = defaultSdk;
}
if (!existsSync(androidDir)) {
  fail(`No Android project at ${androidDir}. Run \`npx cap add android\` in apps/web first.`);
}

console.log(`JAVA_HOME:    ${env.JAVA_HOME}`);
console.log(`ANDROID_HOME: ${env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT}`);

// ------------------------------------------------------------------ the build
function run(label, command, args, cwd) {
  note(label);
  // npm/npx/gradlew are .cmd shims on Windows, so they need a shell there; the
  // whole line is quoted and passed as one string to keep Node from warning
  // about unescaped arguments.
  const quote = (value) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '')}"` : value);
  const result =
    process.platform === 'win32'
      ? spawnSync([command, ...args].map(quote).join(' '), { cwd, env, stdio: 'inherit', shell: true })
      : spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) fail(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${label} failed with exit code ${result.status}. Nothing was shipped.`);
}

run('Building the web bundle with the API origin compiled in', 'npm', ['run', 'build:web'], repoRoot);

const distDir = join(webDir, 'dist');
if (!existsSync(join(distDir, 'index.html'))) fail(`No build output at ${distDir}.`);

// Prove the origin actually reached the bundle rather than trusting the env var.
const bundleText = readdirSync(join(distDir, 'assets'))
  .filter((file) => file.endsWith('.js'))
  .map((file) => readFileSync(join(distDir, 'assets', file), 'utf8'))
  .join('\n');
if (!bundleText.includes(apiBase)) {
  fail(`The built bundle does not contain ${apiBase} — the build ignored VITE_API_BASE, so the APK would not reach the API.`);
}
console.log(`✔ Bundle contains ${apiBase}`);

run('Copying the bundle into the Android project', 'npx', ['cap', 'copy', 'android'], webDir);

// Absolute path, and quoted on Windows: cmd does not search the current
// directory here (NoDefaultCurrentDirectoryInExePath is set), so a bare
// `gradlew.bat` is not found even though the file is right there.
const gradlew = join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
if (!existsSync(gradlew)) fail(`No Gradle wrapper at ${gradlew}.`);

run(
  'Compiling the debug APK (first run downloads Gradle and can take minutes)',
  gradlew,
  ['assembleDebug'],
  androidDir,
);

// ---------------------------------------------------------------- the artefact
const builtApk = join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
if (!existsSync(builtApk)) fail(`Gradle reported success but ${builtApk} is missing.`);

const gradleFile = readFileSync(join(androidDir, 'app', 'build.gradle'), 'utf8');
const versionName = gradleFile.match(/versionName\s+["']([^"']+)["']/)?.[1] ?? '0.0.0';
const target = join(repoRoot, `SafePath-${versionName}-debug.apk`);
copyFileSync(builtApk, target);

const sizeMb = (statSync(target).size / (1024 * 1024)).toFixed(1);
console.log(`\n✔ APK ready: ${target} (${sizeMb} MB, API origin ${apiBase})`);
console.log(`  Install over USB: "${env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT}/platform-tools/adb.exe" install -r "${target}"`);
