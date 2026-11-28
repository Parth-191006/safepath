import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { resolveIdentity } from '../auth/identity';
import type { City } from '../city';
import type { Database } from '../db/database';
import { SqliteContactRepository, type TrustedContact } from '../db/contacts';
import { SqliteContactLinkRepository, maskIdentifier } from '../db/contactLinks';
import { SqlitePushRepository } from '../db/push';
import { SqliteAuthRepository } from '../db/auth';
import { SqliteSosRepository, type SosNotification, type SosSession } from '../db/sos';
import { SlidingWindowRateLimiter } from '../rateLimit';
import { buildAlertMessage, type AlertNotifier } from './notifier';
import type { PushSender } from './push';

export interface SosRouterDependencies {
  db: Database;
  city: City;
  now?: () => Date;
  notifier: AlertNotifier;
  /** Optional second channel for contacts who use SafePath themselves. */
  pushSender?: PushSender;
  limits?: {
    /** SOS alerts per device per hour. */
    sosPerHour?: number;
    /** Trusted contacts per device. */
    contactsPerDevice?: number;
    /** Contact writes per device per minute. */
    contactWritesPerMinute?: number;
    /** How long an SOS stays active before it expires on its own. */
    ttlMinutes?: number;
  };
}

const DEFAULT_LIMITS = {
  sosPerHour: 3,
  contactsPerDevice: 10,
  contactWritesPerMinute: 30,
  ttlMinutes: 60,
} as const;

/** Ops can tune the alert window and hourly cap without a code change. */
export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): SosRouterDependencies['limits'] {
  const perHour = Number(env.SOS_MAX_PER_HOUR);
  const ttlMinutes = Number(env.SOS_TTL_MINUTES);
  return {
    sosPerHour: Number.isFinite(perHour) && perHour >= 1 && perHour <= 20 ? Math.trunc(perHour) : DEFAULT_LIMITS.sosPerHour,
    ttlMinutes:
      Number.isFinite(ttlMinutes) && ttlMinutes >= 5 && ttlMinutes <= 24 * 60
        ? Math.trunc(ttlMinutes)
        : DEFAULT_LIMITS.ttlMinutes,
  };
}

const contactSchema = z.object({
  name: z.string().trim().min(1, 'A contact needs a name').max(80),
  phone: z.string().trim().min(8, 'A contact needs a phone number').max(24),
  relationship: z.string().trim().max(40).optional(),
});

/** Location updates are accepted at most every 5 seconds per session. */
const UPDATE_INTERVAL_MS = 5000;

const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000).optional(),
});

const sosSchema = z.object({
  location: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(100_000).optional(),
    })
    .optional(),
  note: z.string().trim().max(280).optional(),
});

/**
 * SOS and trusted contacts.
 *
 * Two rules shape this file:
 *  - an SOS must never look sent when it was not (so `delivered` is computed from
 *    real provider results, and "no channel configured" is a first-class outcome);
 *  - an ended SOS keeps no location (coordinates are nulled when it ends or expires).
 */
export function createSosRouter(deps: SosRouterDependencies): Router {
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const contacts = new SqliteContactRepository(deps.db);
  const sos = new SqliteSosRepository(deps.db);
  const links = new SqliteContactLinkRepository(deps.db);
  const pushSubscriptions = new SqlitePushRepository(deps.db);
  const profiles = new SqliteAuthRepository(deps.db);
  const sosLimiter = new SlidingWindowRateLimiter(60 * 60_000, limits.sosPerHour);
  const contactLimiter = new SlidingWindowRateLimiter(60_000, limits.contactWritesPerMinute);

  const router = Router();

  router.use((_req: Request, res: Response, next: NextFunction) => {
    // Locations and phone numbers are never cacheable.
    res.setHeader('cache-control', 'no-store');
    res.setHeader('pragma', 'no-cache');
    next();
  });

  // Signed-in account first, anonymous device token second. Both resolve to a user.
  const identify = resolveIdentity(deps.db, now);
  router.use('/contacts', identify);
  router.use('/sos', identify);

  const currentUserId = (res: Response): string => res.locals.userId as string;

  // --- trusted contacts -------------------------------------------------------

  router.get('/contacts', (_req: Request, res: Response) => {
    res.json({ contacts: contacts.list(currentUserId(res)) });
  });

  router.post('/contacts', (req: Request, res: Response) => {
    const userId = currentUserId(res);
    if (!contactLimiter.allow(userId, now().getTime())) {
      res.status(429).json({ error: 'rate_limited', message: 'Too many contact changes. Wait a minute and try again.' });
      return;
    }

    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_contact',
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'contact'}: ${issue.message}`),
      });
      return;
    }

    const phone = normalisePhone(parsed.data.phone);
    if (!phone) {
      res.status(400).json({
        error: 'invalid_phone',
        message: 'Use an international number, e.g. +91 98765 43210.',
      });
      return;
    }

    const existing = contacts.list(userId);
    if (existing.some((contact) => contact.phone === phone)) {
      res.status(409).json({ error: 'duplicate_contact', message: 'That number is already a trusted contact.' });
      return;
    }
    if (existing.length >= limits.contactsPerDevice) {
      res.status(409).json({
        error: 'contact_limit',
        message: `You can save up to ${limits.contactsPerDevice} trusted contacts.`,
      });
      return;
    }

    const at = now();
    const contact = contacts.create(
      userId,
      { name: parsed.data.name, phone, relationship: parsed.data.relationship ?? null },
      at,
    );
    // Quietly offers the contact a link if they use SafePath. The response says
    // nothing about whether that number has an account.
    links.createForContact({ contactId: contact.id, senderUserId: userId, phone, now: at });
    res.status(201).json({ contact });
  });

  router.delete('/contacts/:id', (req: Request, res: Response) => {
    const userId = currentUserId(res);
    const contactId = String(req.params.id ?? '');
    // Revoking access only applies to a contact this user actually owns.
    if (contacts.list(userId).some((contact) => contact.id === contactId)) {
      links.revokeForContact(contactId, now());
    }
    const removed = contacts.remove(userId, contactId);
    if (!removed) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.status(204).end();
  });

  // --- SOS --------------------------------------------------------------------

  router.get('/sos/active', (_req: Request, res: Response) => {
    const userId = currentUserId(res);
    sos.expireDue(now().toISOString());
    const session = sos.findActive(userId);
    if (!session) {
      res.json({ session: null, notifications: [] });
      return;
    }
    res.json({
      session: publicSession(session),
      notifications: sos.listNotifications(session.id),
      acks: sos.listAcks(session.id),
    });
  });

  router.post('/sos', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = currentUserId(res);
      const requestedAt = now();
      sos.expireDue(requestedAt.toISOString());

      if (!sosLimiter.allow(userId, requestedAt.getTime())) {
        res.status(429).json({
          error: 'sos_rate_limited',
          message: `That is ${limits.sosPerHour} SOS alerts in an hour. If someone is in danger, call 112.`,
        });
        return;
      }

      const active = sos.findActive(userId);
      if (active) {
        res.status(409).json({
          error: 'sos_active',
          message: 'An SOS is already active on this device. Cancel it before starting another.',
          session: publicSession(active),
        });
        return;
      }

      const parsed = sosSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'invalid_sos',
          issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
        });
        return;
      }

      const savedContacts = contacts.list(userId);
      if (savedContacts.length === 0) {
        // Fails loudly by design: nothing was sent and the app says so.
        res.status(409).json({
          error: 'no_trusted_contacts',
          message: 'Add a trusted contact before sending an SOS. Nothing was sent.',
        });
        return;
      }

      const location = parsed.data.location;
      const session = sos.create({
        userId,
        startedAt: requestedAt,
        expiresAt: new Date(requestedAt.getTime() + limits.ttlMinutes * 60_000),
        lat: location?.lat ?? null,
        lon: location?.lon ?? null,
        accuracyMeters: location?.accuracy ?? null,
      });

      const sharePath = `/share/${session.token}`;
      const shareUrl = `${publicBaseUrl(req)}${sharePath}`;
      const body = buildAlertMessage({
        lat: session.lastLat,
        lon: session.lastLon,
        accuracyMeters: location?.accuracy ?? null,
        startedAt: requestedAt,
        timeZone: deps.city.timeZone,
        cityName: deps.city.name,
        note: parsed.data.note ?? null,
        shareUrl,
      });

      const results = await Promise.all(
        savedContacts.map(async (contact) => {
          const result = await deps.notifier.send({ to: contact.phone, body });
          const notification: SosNotification = {
            contactId: contact.id,
            contactName: contact.name,
            contactPhone: contact.phone,
            channel: result.channel,
            status: result.ok ? 'sent' : result.skipped ? 'skipped' : 'failed',
            detail: result.ok ? null : result.detail,
            twilioSid: result.messageSid ?? null,
          };
          return notification;
        }),
      );

      const profile = profiles.profileForUser(userId);
      results.push(
        ...(await pushAlerts({
          session,
          sharePath,
          savedContacts,
          links,
          pushSubscriptions,
          pushSender: deps.pushSender,
          senderLabel: profile.displayName?.trim() || maskIdentifier(profile.identifier),
          now: now(),
        })),
      );

      sos.recordNotifications(session.id, results, now());

      const delivered = results.filter((result) => result.status === 'sent').length;
      res.status(201).json({
        // The single field a client must branch on. False means nobody was told.
        delivered: delivered > 0,
        summary: {
          contacts: results.length,
          delivered,
          failed: results.filter((result) => result.status === 'failed').length,
          skipped: results.filter((result) => result.status === 'skipped').length,
          channel: deps.notifier.channel,
        },
        session: publicSession(session),
        // Owner-only: the link contacts can open while this SOS is active.
        shareToken: session.token,
        sharePath,
        shareUrl,
        notifications: results,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/sos/:id/location', (req: Request, res: Response) => {
    const userId = currentUserId(res);
    const session = sos.findForUser(userId, String(req.params.id ?? ''));
    if (!session) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (session.status !== 'active') {
      res.status(409).json({ error: 'sos_not_active', message: 'This SOS has ended, so its location is no longer shared.' });
      return;
    }

    const parsed = locationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_location' });
      return;
    }

    const at = now();
    const lastFix = session.lastFixAt ? Date.parse(session.lastFixAt) : 0;
    const waitMs = lastFix + UPDATE_INTERVAL_MS - at.getTime();
    if (waitMs > 0) {
      res.status(429).json({ error: 'update_throttled', retryAfterMs: waitMs });
      return;
    }

    const updated = sos.touchLocation(userId, session.id, parsed.data.lat, parsed.data.lon, at.toISOString());
    if (!updated) {
      res.status(409).json({ error: 'sos_not_active' });
      return;
    }
    const fresh = sos.findForUser(userId, session.id);
    res.json({ session: fresh ? publicSession(fresh) : publicSession(session) });
  });

  router.get('/sos/:id', (req: Request, res: Response) => {
    const session = sos.findForUser(currentUserId(res), String(req.params.id ?? ''));
    if (!session) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({
      session: publicSession(session),
      notifications: sos.listNotifications(session.id),
      acks: sos.listAcks(session.id),
    });
  });

  router.post('/sos/:id/cancel', (req: Request, res: Response) => {
    const userId = currentUserId(res);
    const existing = sos.findForUser(userId, String(req.params.id ?? ''));
    if (!existing) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (existing.status !== 'active') {
      res.json({ session: publicSession(existing), notifications: sos.listNotifications(existing.id) });
      return;
    }
    const ended = sos.end(userId, existing.id, 'cancelled', now().toISOString());
    res.json({
      session: ended ? publicSession(ended) : publicSession(existing),
      notifications: sos.listNotifications(existing.id),
    });
  });

  return router;
}

/**
 * Push alerts to contacts who accepted a link on their own account.
 *
 * Never the only channel: SMS and the share link already went out, so a failure here
 * is recorded (and shown to the sender) rather than treated as the alert itself.
 */
async function pushAlerts(params: {
  session: SosSession;
  sharePath: string;
  savedContacts: TrustedContact[];
  links: SqliteContactLinkRepository;
  pushSubscriptions: SqlitePushRepository;
  pushSender: PushSender | undefined;
  senderLabel: string;
  now: Date;
}): Promise<SosNotification[]> {
  const { pushSender } = params;
  if (!pushSender || !pushSender.configured()) return [];

  const notifications: SosNotification[] = [];
  for (const link of params.links.acceptedForSender(params.session.userId)) {
    const contact = params.savedContacts.find((candidate) => candidate.id === link.contactId);
    if (!contact) continue;

    const subscriptions = params.pushSubscriptions.listForUser(link.inviteeUserId);
    if (subscriptions.length === 0) {
      notifications.push({
        contactId: contact.id,
        contactName: contact.name,
        contactPhone: contact.phone,
        channel: 'push',
        status: 'skipped',
        detail: 'signed in, but this device has no push subscription',
      });
      continue;
    }

    for (const subscription of subscriptions) {
      const delivery = await pushSender.send(subscription, {
        title: `${params.senderLabel} sent an SOS`,
        body: 'Open SafePath to see the last shared location.',
        url: params.sharePath,
        tag: params.session.id,
      });
      if (delivery.gone) params.pushSubscriptions.deleteByEndpoint(subscription.endpoint);
      else if (delivery.ok) params.pushSubscriptions.markSuccess(subscription.endpoint, params.now);
      else params.pushSubscriptions.markFailure(subscription.endpoint);

      notifications.push({
        contactId: contact.id,
        contactName: contact.name,
        contactPhone: contact.phone,
        channel: 'push',
        status: delivery.ok ? 'sent' : 'failed',
        detail: delivery.ok ? null : delivery.detail,
      });
    }
  }
  return notifications;
}

function publicSession(session: SosSession): Omit<SosSession, 'userId'> {
  const { userId: _userId, ...rest } = session;
  return rest;
}

/** Public web origin used in contact alerts; explicit config beats a spoofable Host. */
function publicBaseUrl(req: Request): string {
  const configured = (process.env.SAFEPATH_PUBLIC_URL ?? '').trim().replace(/\/$/, '');
  if (configured.length > 0) return configured;
  const host = req.get('host') ?? 'localhost:4000';
  return `${req.protocol}://${host}`;
}

/** Accepts +91 98765 43210, 0091…, (0253) 123-4567 and stores digits with an optional +. */
export function normalisePhone(raw: string): string | null {
  const trimmed = raw.trim();
  // Only digits and ordinary separators: "+91 98765 43210 ext 4" is not a number.
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/[^\d+]/g, '');
  if (!/^\+?\d{8,15}$/.test(digits)) return null;
  return digits;
}
