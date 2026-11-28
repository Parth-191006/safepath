import { createHash } from 'node:crypto';
import type { Request } from 'express';

export const DEVICE_HEADER = 'x-safepath-device';

/** Random browser token; long enough that guessing one is not practical. */
const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Returns the stored-form hash, or null when the header is missing or malformed. */
export function deviceHashFromRequest(req: Request): string | null {
  const raw = req.header(DEVICE_HEADER);
  if (typeof raw !== 'string') return null;
  const token = raw.trim();
  if (!DEVICE_TOKEN_PATTERN.test(token)) return null;
  return hashDeviceToken(token);
}
