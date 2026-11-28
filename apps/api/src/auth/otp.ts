import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const CODE_LENGTH = 6;
export const CODE_TTL_MINUTES = 10;
export const MAX_ATTEMPTS = 5;

/** Six digits, generated with a CSPRNG. */
export function generateCode(): string {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');
}

function digest(identifier: string, code: string, pepper: string): string {
  return createHmac('sha256', pepper).update(`${identifier}:${code}`).digest('hex');
}

export function hashCode(identifier: string, code: string, pepper: string): string {
  return digest(identifier, code, pepper);
}

/** Constant-time comparison of the stored hash and the submitted code. */
export function codeMatches(identifier: string, code: string, storedHash: string, pepper: string): boolean {
  const candidate = Buffer.from(digest(identifier, code, pepper), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type IdentifierKind = 'email' | 'phone';

/** Normalises an email or phone into the identifier stored on the account. */
export function normaliseIdentifier(raw: string): { identifier: string; kind: IdentifierKind } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 120) return null;

  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    return EMAIL_PATTERN.test(email) ? { identifier: email, kind: 'email' } : null;
  }

  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/[^\d+]/g, '');
  if (!/^\+?\d{8,15}$/.test(digits)) return null;
  return { identifier: digits, kind: 'phone' };
}
