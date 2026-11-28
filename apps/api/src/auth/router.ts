import { randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { SqliteAuthRepository } from '../db/auth';
import { SqliteContactLinkRepository, maskIdentifier } from '../db/contactLinks';
import type { Database } from '../db/database';
import { SlidingWindowRateLimiter } from '../rateLimit';
import { deviceHashFromRequest } from '../sos/identity';
import { bearerToken, hashToken, resolveIdentity } from './identity';
import { codeMatches, generateCode, hashCode, MAX_ATTEMPTS, normaliseIdentifier, CODE_TTL_MINUTES } from './otp';
import { createCodeSender, type CodeSender } from './sender';

export interface AuthRouterDependencies {
  db: Database;
  now?: () => Date;
  sender?: CodeSender;
  /** True only for development delivery, where the code is echoed back. */
  exposeCode?: boolean;
  pepper?: string;
  sessionDays?: number;
}

const identifierSchema = z.object({ identifier: z.string().trim().min(3).max(120) });
const verifySchema = z.object({
  identifier: z.string().trim().min(3).max(120),
  code: z.string().trim().regex(/^\d{6}$/),
});

/** A missing pepper is a development convenience, not a production default. */
export function resolvePepper(env: NodeJS.ProcessEnv = process.env): { pepper: string; generated: boolean } {
  const configured = (env.AUTH_PEPPER ?? '').trim();
  if (configured.length >= 16) return { pepper: configured, generated: false };
  return { pepper: randomBytes(24).toString('hex'), generated: true };
}

/**
 * Sign-in with a one-time code.
 *
 * Codes are hashed with an HMAC pepper, single-use, expire in 10 minutes and allow
 * five attempts. Delivery is explicit: SMS when configured, dev echo outside
 * production, otherwise a loud 502 instead of a code nobody receives.
 */
export function createAuthRouter(deps: AuthRouterDependencies): Router {
  const now = deps.now ?? (() => new Date());
  const repo = new SqliteAuthRepository(deps.db);
  const pepper = deps.pepper ?? resolvePepper().pepper;
  const sender = deps.sender ?? createCodeSender().sender;
  const exposeCode = deps.exposeCode ?? false;
  const sessionDays = deps.sessionDays ?? 30;

  const perIdentifier = new SlidingWindowRateLimiter(10 * 60_000, 5);
  const perIp = new SlidingWindowRateLimiter(60 * 60_000, 20);

  const router = Router();
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });

  router.post('/auth/request-code', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = identifierSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_identifier', message: 'Enter an email address or phone number.' });
        return;
      }
      const normalised = normaliseIdentifier(parsed.data.identifier);
      if (!normalised) {
        res.status(400).json({ error: 'invalid_identifier', message: 'Enter an email address or phone number.' });
        return;
      }

      const at = now().getTime();
      if (!perIdentifier.allow(normalised.identifier, at) || !perIp.allow(req.ip ?? 'unknown', at)) {
        res.status(429).json({ error: 'rate_limited', message: 'Too many codes requested. Try again in a few minutes.' });
        return;
      }

      const code = generateCode();
      const { expiresAt } = repo.createOtp(
        normalised.identifier,
        hashCode(normalised.identifier, code, pepper),
        now(),
        CODE_TTL_MINUTES,
      );

      const delivery = await sender.send(normalised.identifier, normalised.kind, code);
      if (!delivery.ok) {
        res.status(502).json({
          error: 'code_delivery_failed',
          message: 'SafePath could not send a sign-in code.',
          detail: delivery.detail,
        });
        return;
      }

      res.status(202).json({
        delivery: delivery.channel,
        expiresAt,
        ...(exposeCode ? { devCode: code, warning: 'Development delivery: this code is in the response.' } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/verify', (req: Request, res: Response) => {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_code', message: 'Enter the six-digit code from your message.' });
      return;
    }
    const normalised = normaliseIdentifier(parsed.data.identifier);
    if (!normalised) {
      res.status(400).json({ error: 'invalid_identifier' });
      return;
    }

    const otp = repo.latestOtp(normalised.identifier);
    if (!otp) {
      res.status(400).json({ error: 'invalid_code', message: 'Request a new code and try again.' });
      return;
    }
    if (Date.parse(otp.expiresAt) <= now().getTime()) {
      res.status(400).json({ error: 'code_expired', message: 'That code has expired. Request a new one.' });
      return;
    }
    if (otp.attempts >= MAX_ATTEMPTS) {
      res.status(429).json({ error: 'too_many_attempts', message: 'Too many wrong codes. Request a new one.' });
      return;
    }
    if (!codeMatches(normalised.identifier, parsed.data.code, otp.codeHash, pepper)) {
      repo.registerFailedAttempt(otp.id);
      res.status(400).json({
        error: 'invalid_code',
        message: `That code is not right. ${MAX_ATTEMPTS - otp.attempts - 1} attempts left.`,
      });
      return;
    }

    repo.consumeOtp(otp.id, now());
    const userId = repo.upsertUserByIdentifier(normalised.identifier, now());

    // Carry pilot contacts over from this browser's device identity, if any.
    const deviceHash = deviceHashFromRequest(req);
    const adoptedContacts = deviceHash ? repo.adoptDeviceContacts(deviceHash, userId) : 0;

    // Invitations sent to this number before the account existed are attached now.
    const linkedInvites =
      normalised.kind === 'phone'
        ? new SqliteContactLinkRepository(deps.db).claimForUser(userId, normalised.identifier, now())
        : 0;

    const token = randomBytes(32).toString('hex');
    const expiresAt = repo.createSession(userId, hashToken(token), now(), sessionDays);

    res.json({
      token,
      expiresAt,
      adoptedContacts,
      linkedInvites,
      user: { id: userId, identifier: normalised.identifier, kind: normalised.kind },
    });
  });

  router.get('/auth/me', resolveIdentity(deps.db, now), (_req: Request, res: Response) => {
    const identity = res.locals.identity as { userId: string; kind: 'account' | 'device' };
    const profile = repo.profileForUser(identity.userId);
    res.json({
      signedIn: identity.kind === 'account',
      user: {
        id: identity.userId,
        identifier: profile.identifier,
        displayName: profile.displayName,
        label: profile.displayName?.trim() || maskIdentifier(profile.identifier),
      },
    });
  });

  /** Display name shown to the contacts this user invites (initials or first name). */
  router.patch('/auth/profile', resolveIdentity(deps.db, now), (req: Request, res: Response) => {
    const identity = res.locals.identity as { userId: string; kind: 'account' | 'device' } | undefined;
    if (identity?.kind !== 'account') {
      res.status(403).json({ error: 'signin_required', message: 'Sign in to set a display name.' });
      return;
    }
    const parsed = z.object({ displayName: z.string().trim().max(60).nullable() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_profile' });
      return;
    }
    repo.setDisplayName(identity.userId, parsed.data.displayName);
    const profile = repo.profileForUser(identity.userId);
    res.json({
      user: {
        id: identity.userId,
        identifier: profile.identifier,
        displayName: profile.displayName,
        label: profile.displayName?.trim() || maskIdentifier(profile.identifier),
      },
    });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const token = bearerToken(req);
    if (token) repo.revokeSession(hashToken(token), now());
    res.status(204).end();
  });

  return router;
}
