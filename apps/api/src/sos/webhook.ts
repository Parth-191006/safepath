import express, { Router, type Request, type Response } from 'express';
import type { Database } from '../db/database';
import { SqliteSosRepository } from '../db/sos';
import { publicApiOrigin } from '../env';
import { verifyTwilioSignature } from './twilio';

export interface TwilioWebhookDependencies {
  db: Database;
  /** Falls back to TWILIO_AUTH_TOKEN; without it the webhook refuses every call. */
  authToken?: string;
  /** Public origin Twilio will call; must match the StatusCallback we sent. */
  publicUrl?: string;
}

/**
 * Twilio delivery-status callbacks.
 *
 * Signature-verified, because an unauthenticated endpoint that flips a notification
 * from "sent" to "delivered" would let anyone fake a safety-critical confirmation.
 * Unknown or intermediate statuses are acknowledged and ignored.
 */
export function createTwilioWebhookRouter(deps: TwilioWebhookDependencies): Router {
  const sos = new SqliteSosRepository(deps.db);
  const router = Router();
  const form = express.urlencoded({ extended: false, limit: '16kb' });

  router.post('/webhooks/twilio/status', form, (req: Request, res: Response) => {
    const authToken = deps.authToken ?? (process.env.TWILIO_AUTH_TOKEN ?? '').trim();
    if (!authToken) {
      // Nothing can be verified, so nothing is accepted.
      res.status(503).json({ error: 'webhook_not_configured' });
      return;
    }

    const base = (deps.publicUrl ?? publicApiOrigin()).trim().replace(/\/$/, '');
    const url = base
      ? `${base}/api/webhooks/twilio/status`
      : `${req.protocol}://${req.get('host') ?? 'localhost:4000'}/api/webhooks/twilio/status`;

    const params = Object.fromEntries(
      Object.entries((req.body ?? {}) as Record<string, unknown>).map(([key, value]) => [key, String(value)]),
    );
    const signature = req.header('x-twilio-signature') ?? '';
    if (!verifyTwilioSignature(url, params, authToken, signature)) {
      res.status(403).json({ error: 'invalid_signature' });
      return;
    }

    const messageSid = params.MessageSid;
    const status = params.MessageStatus;
    if (!messageSid || !status) {
      res.status(400).json({ error: 'missing_fields' });
      return;
    }

    sos.applyDeliveryStatus(messageSid, status);
    // Twilio retries anything that is not 2xx; this was accepted.
    res.status(204).end();
  });

  return router;
}
