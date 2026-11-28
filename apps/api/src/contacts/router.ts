import { Router, type NextFunction, type Request, type Response } from 'express';
import { SlidingWindowRateLimiter } from '../rateLimit';
import { z } from 'zod';
import { resolveIdentity } from '../auth/identity';
import { SqliteContactLinkRepository } from '../db/contactLinks';
import type { Database } from '../db/database';
import { SqlitePushRepository } from '../db/push';
import { SqliteSosRepository } from '../db/sos';
import type { PushSender } from '../sos/push';

export interface ContactRouterDependencies {
  db: Database;
  now?: () => Date;
  pushSender: PushSender;
  /** Public VAPID key handed to the browser so it can subscribe. */
  vapidPublicKey?: string;
  /** Public web origin for building share paths a notification can open. */
  publicUrl?: string;
}

const subscriptionSchema = z.object({
  endpoint: z.string().url().startsWith('https://').max(2048),
  keys: z.object({
    p256dh: z.string().min(16).max(255),
    auth: z.string().min(8).max(255),
  }),
});

/**
 * The invitee side of trusted contacts.
 *
 * Nothing here tells a sender whether a number has an account: an invitation only
 * appears inside the invitee's own signed-in session, and the sender's contact list
 * is unchanged either way. Accepting is what grants access — a phone number in
 * someone's contact book is not consent to be watched.
 */
export function createContactRouter(deps: ContactRouterDependencies): Router {
  const now = deps.now ?? (() => new Date());
  const links = new SqliteContactLinkRepository(deps.db);
  const sos = new SqliteSosRepository(deps.db);
  const push = new SqlitePushRepository(deps.db);

  // A test alert must not become a way to buzz someone's phone repeatedly.
  const testLimiter = new SlidingWindowRateLimiter(60 * 60_000, 5);

  const router = Router();
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });

  const identify = resolveIdentity(deps.db, now);
  router.use(['/contact-links', '/contact-sos', '/push'], identify);

  const userId = (res: Response): string => res.locals.userId as string;

  /** Invitations and alerts belong to an account, not to an anonymous device. */
  const accountOnly = (_req: Request, res: Response, next: NextFunction): void => {
    const identity = res.locals.identity as { kind: 'account' | 'device' } | undefined;
    if (identity?.kind !== 'account') {
      res.status(403).json({
        error: 'signin_required',
        message: 'Sign in to see invitations and alerts from your trusted contacts.',
      });
      return;
    }
    next();
  };

  router.get('/contact-links', accountOnly, (_req: Request, res: Response) => {
    res.json({ links: links.listIncoming(userId(res)) });
  });

  router.post('/contact-links/:id/accept', accountOnly, (req: Request, res: Response) => {
    const ok = links.respond(userId(res), String(req.params.id ?? ''), 'accepted', now());
    if (!ok) {
      res.status(404).json({ error: 'not_found', message: 'That invitation is no longer available.' });
      return;
    }
    res.json({ accepted: true, links: links.listIncoming(userId(res)) });
  });

  router.post('/contact-links/:id/decline', accountOnly, (req: Request, res: Response) => {
    const ok = links.respond(userId(res), String(req.params.id ?? ''), 'declined', now());
    if (!ok) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ accepted: false, links: links.listIncoming(userId(res)) });
  });

  /** Active SOS from senders this account accepted. */
  router.get('/contact-sos', accountOnly, (_req: Request, res: Response) => {
    const me = userId(res);
    sos.expireDue(now().toISOString());
    const alerts = links.acceptedInvitees(me).flatMap((sender) => {
      const session = sos.findActive(sender.senderUserId);
      if (!session) return [];
      return [
        {
          sosId: session.id,
          senderLabel: sender.senderLabel,
          startedAt: session.startedAt,
          expiresAt: session.expiresAt,
          lastFixAt: session.lastFixAt,
          location:
            session.lastLat !== null && session.lastLon !== null
              ? { lat: session.lastLat, lon: session.lastLon }
              : null,
          sharePath: `/share/${session.token}`,
          acknowledged: sos.hasAck(session.id, me),
        },
      ];
    });
    res.json({ alerts });
  });

  router.post('/contact-sos/:sosId/ack', accountOnly, (req: Request, res: Response) => {
    const me = userId(res);
    const session = sos.findById(String(req.params.sosId ?? ''));
    if (!session) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    // Only an accepted contact of the sender may answer for this SOS.
    if (!links.isAcceptedContactOf(me, session.userId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (session.status !== 'active') {
      res.status(409).json({ error: 'sos_not_active', message: 'This SOS has already ended.' });
      return;
    }
    const contactName =
      links.acceptedInvitees(me).find((sender) => sender.senderUserId === session.userId)?.contactName ?? 'Contact';
    sos.addAck(session.id, me, contactName, now());
    res.json({ acknowledged: true, acks: sos.listAcks(session.id) });
  });

  // --- push ------------------------------------------------------------------

  router.get('/push/config', (_req: Request, res: Response) => {
    res.json({
      enabled: deps.pushSender.configured(),
      publicKey: deps.pushSender.configured() ? (deps.vapidPublicKey ?? null) : null,
    });
  });

  router.post('/push/subscribe', accountOnly, (req: Request, res: Response) => {
    if (!deps.pushSender.configured()) {
      res.status(503).json({ error: 'push_not_configured', message: 'Push alerts are not available on this server.' });
      return;
    }
    const parsed = subscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_subscription' });
      return;
    }
    push.save(
      userId(res),
      {
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
      },
      now(),
    );
    res.status(201).json({ subscribed: true });
  });

  /**
   * Sends a real push to this account's own devices, so someone holding a phone can
   * confirm the OS notification arrives — the one step a server test cannot prove.
   */
  router.post('/push/test', accountOnly, async (_req: Request, res: Response) => {
    if (!deps.pushSender.configured()) {
      res.status(503).json({ error: 'push_not_configured', message: 'Push alerts are not set up on this server.' });
      return;
    }

    const me = userId(res);
    if (!testLimiter.allow(me, now().getTime())) {
      res.status(429).json({ error: 'rate_limited', message: 'That is five test alerts in an hour. Try later.' });
      return;
    }

    const subscriptions = push.listForUser(me);
    if (subscriptions.length === 0) {
      res.status(409).json({
        error: 'no_devices',
        message: 'No device is subscribed yet. Open SafePath on the phone, sign in, and turn on alerts first.',
      });
      return;
    }

    const results: Array<{ ok: boolean; detail: string }> = [];
    for (const subscription of subscriptions) {
      const delivery = await deps.pushSender.send(subscription, {
        title: 'Test alert from SafePath',
        body: 'If you can see this, SOS alerts will reach this phone.',
        url: '/',
        tag: 'safepath-test',
      });
      if (delivery.gone) push.deleteByEndpoint(subscription.endpoint);
      else if (delivery.ok) push.markSuccess(subscription.endpoint, now());
      else push.markFailure(subscription.endpoint);
      results.push({ ok: delivery.ok, detail: delivery.detail });
    }

    const sent = results.filter((result) => result.ok).length;
    res.json({ sent, failed: results.length - sent, results });
  });

  router.delete('/push/subscribe', accountOnly, (req: Request, res: Response) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    if (!endpoint) {
      res.status(400).json({ error: 'invalid_subscription' });
      return;
    }
    push.remove(userId(res), endpoint);
    res.status(204).end();
  });

  return router;
}
