import webpush from 'web-push';
import type { StoredSubscription } from '../db/push';

export interface PushMessage {
  title: string;
  body: string;
  /** Relative path the notification opens, e.g. `/share/<token>`. */
  url?: string;
  tag?: string;
}

export interface PushDelivery {
  ok: boolean;
  detail: string;
  /** True when the endpoint is dead and should be deleted. */
  gone?: boolean;
}

export interface PushSender {
  configured(): boolean;
  send(subscription: StoredSubscription, message: PushMessage): Promise<PushDelivery>;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/**
 * Nothing configured: alerts degrade to SMS + share link, and the app says so.
 * Push is an addition, never the only way to reach someone.
 */
export class DisabledPushSender implements PushSender {
  configured(): boolean {
    return false;
  }

  async send(): Promise<PushDelivery> {
    return { ok: false, detail: 'Push alerts are not configured on this server' };
  }
}

export class WebPushSender implements PushSender {
  private readonly transport: typeof webpush.sendNotification;

  constructor(keys: VapidKeys, transport: typeof webpush.sendNotification = webpush.sendNotification.bind(webpush)) {
    this.transport = transport;
    webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  }

  configured(): boolean {
    return true;
  }

  async send(subscription: StoredSubscription, message: PushMessage): Promise<PushDelivery> {
    try {
      await this.transport(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        JSON.stringify({ title: message.title, body: message.body, url: message.url, tag: message.tag }),
        { TTL: 300, urgency: 'high' },
      );
      return { ok: true, detail: 'accepted by the push service' };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return { ok: false, detail: 'subscription expired', gone: true };
      if (status === 403) return { ok: false, detail: 'push keys rejected by the push service' };
      return { ok: false, detail: status ? `push service responded ${status}` : 'could not reach the push service' };
    }
  }
}

export function createPushSenderFromEnv(env: NodeJS.ProcessEnv = process.env): PushSender {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = (env.VAPID_SUBJECT ?? '').trim() || 'mailto:pilot@safepath.local';
  if (!publicKey || !privateKey) return new DisabledPushSender();
  return new WebPushSender({ publicKey, privateKey, subject });
}
