import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPO_ROOT } from './paths';

/**
 * Minimal .env loader — no dependency, and it never overwrites a variable that
 * is already set in the real environment (deployment wins over a local file).
 */
/**
 * Public origin of the API, used for callbacks a provider must reach.
 *
 * Deliberately separate from `SAFEPATH_PUBLIC_URL` (the web app): SMS share links
 * point at the app, but Twilio's delivery callback has to reach the API, and those
 * two can be on different hosts. Falls back to the web origin for same-origin setups.
 */
export function publicApiOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return (env.SAFEPATH_API_URL ?? env.SAFEPATH_PUBLIC_URL ?? '').trim().replace(/\/$/, '');
}

export function loadDotEnv(filePath: string = resolve(REPO_ROOT, '.env')): void {
  if (!existsSync(filePath)) return;
  const contents = readFileSync(filePath, 'utf8');
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (key in process.env) continue;
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
