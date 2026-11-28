import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { SqliteAuthRepository } from '../db/auth';
import type { Database } from '../db/database';
import { SqliteUserRepository } from '../db/users';
import { deviceHashFromRequest } from '../sos/identity';

export interface Identity {
  userId: string;
  kind: 'account' | 'device';
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function bearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,256})$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Resolves the caller: a signed-in account first, then the anonymous device token.
 * Both end up as a `users` row, so everything downstream (contacts, SOS) is unchanged.
 */
export function resolveIdentity(db: Database, now: () => Date): RequestHandler {
  const auth = new SqliteAuthRepository(db);
  const users = new SqliteUserRepository(db);

  return (req: Request, res: Response, next) => {
    const token = bearerToken(req);
    if (token) {
      const session = auth.findSession(hashToken(token), now());
      if (!session) {
        res.status(401).json({ error: 'session_expired', message: 'Your session has expired. Sign in again.' });
        return;
      }
      res.locals.userId = session.userId;
      res.locals.identity = { userId: session.userId, kind: 'account' } satisfies Identity;
      next();
      return;
    }

    const deviceHash = deviceHashFromRequest(req);
    if (!deviceHash) {
      res.status(401).json({
        error: 'device_required',
        message: 'SafePath could not identify this device. Reload the app and try again.',
      });
      return;
    }
    const user = users.findOrCreateByDeviceHash(deviceHash, now());
    res.locals.userId = user.id;
    res.locals.identity = { userId: user.id, kind: 'device' } satisfies Identity;
    next();
  };
}
