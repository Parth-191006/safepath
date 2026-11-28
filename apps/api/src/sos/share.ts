import { Router, type Request, type Response } from 'express';
import type { Database } from '../db/database';
import { SqliteSosRepository } from '../db/sos';

export interface ShareRouterDependencies {
  db: Database;
  now?: () => Date;
}

const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9]{16,128}$/;

/**
 * Public, read-only view of one SOS, keyed by an unguessable token.
 *
 * It returns only what a trusted contact needs: whether the SOS is still running,
 * when it expires, and the last position while it is active. Once the SOS ends or
 * expires, `location` is null — the coordinates are already deleted from the row.
 * No names, phone numbers or account ids are exposed.
 */
export function createShareRouter({ db, now = () => new Date() }: ShareRouterDependencies): Router {
  const sos = new SqliteSosRepository(db);
  const router = Router();

  router.get('/share/:token', (req: Request, res: Response) => {
    res.setHeader('cache-control', 'no-store');
    const token = String(req.params.token ?? '');
    if (!SHARE_TOKEN_PATTERN.test(token)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    sos.expireDue(now().toISOString());
    const session = sos.findByToken(token);
    if (!session) {
      res.status(404).json({ error: 'not_found', message: 'This link is not valid.' });
      return;
    }

    const active = session.status === 'active';
    res.json({
      status: session.status,
      active,
      startedAt: session.startedAt,
      expiresAt: session.expiresAt,
      endedAt: session.endedAt,
      lastFixAt: session.lastFixAt,
      location: active && session.lastLat !== null && session.lastLon !== null
        ? { lat: session.lastLat, lon: session.lastLon }
        : null,
    });
  });

  return router;
}
