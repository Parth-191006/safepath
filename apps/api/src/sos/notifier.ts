import { publicApiOrigin } from '../env';
import { sendTwilioSms, type TwilioConfig } from './twilio';

export interface OutboundAlert {
  to: string;
  body: string;
}

export interface NotifierResult {
  /** Provider/channel label, e.g. `sms`. */
  channel: string;
  ok: boolean;
  /** Why it failed, or why it was skipped. Never contains the message body. */
  detail: string;
  /** True when no provider is configured, so nothing was even attempted. */
  skipped: boolean;
  /** Provider message id, used to correlate delivery callbacks. */
  messageSid?: string;
}

export interface AlertNotifier {
  channel: string;
  configured(): boolean;
  send(alert: OutboundAlert): Promise<NotifierResult>;
}

/**
 * Used when no channel is configured. It does not pretend to deliver: the SOS
 * response carries `delivered: false` and the app tells the user to call 112.
 */
export class UnconfiguredNotifier implements AlertNotifier {
  readonly channel = 'none';

  constructor(private readonly reason = 'No alert channel is configured (set SMS_ENABLED and Twilio credentials)') {}

  configured(): boolean {
    return false;
  }

  async send(): Promise<NotifierResult> {
    return { channel: this.channel, ok: false, detail: this.reason, skipped: true };
  }
}

export class SmsNotifier implements AlertNotifier {
  readonly channel = 'sms';

  constructor(
    private readonly config: TwilioConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly statusCallbackUrl?: string,
  ) {}

  configured(): boolean {
    return true;
  }

  async send(alert: OutboundAlert): Promise<NotifierResult> {
    const delivery = await sendTwilioSms(this.config, alert.to, alert.body, {
      fetchImpl: this.fetchImpl,
      ...(this.statusCallbackUrl ? { statusCallbackUrl: this.statusCallbackUrl } : {}),
    });
    return {
      channel: this.channel,
      ok: delivery.ok,
      detail: delivery.detail,
      skipped: false,
      ...(delivery.messageSid ? { messageSid: delivery.messageSid } : {}),
    };
  }
}

/**
 * Channel selection is explicit and conservative: SMS is only used when
 * SMS_ENABLED is literally `true` and all three Twilio values are present.
 * Everything else falls back to the "not configured" notifier, which fails loudly.
 */
export function createNotifierFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): AlertNotifier {
  const enabled = (env.SMS_ENABLED ?? '').trim().toLowerCase() === 'true';
  const accountSid = (env.TWILIO_ACCOUNT_SID ?? '').trim();
  const authToken = (env.TWILIO_AUTH_TOKEN ?? '').trim();
  const fromNumber = (env.TWILIO_FROM_NUMBER ?? '').trim();

  if (!enabled) return new UnconfiguredNotifier('SMS alerts are switched off on this server (SMS_ENABLED=false)');
  if (!accountSid || !authToken || !fromNumber) {
    return new UnconfiguredNotifier('SMS is enabled but the Twilio credentials are incomplete');
  }
  const publicUrl = publicApiOrigin(env);
  return new SmsNotifier(
    { accountSid, authToken, fromNumber },
    fetchImpl,
    publicUrl ? `${publicUrl}/api/webhooks/twilio/status` : undefined,
  );
}

export interface AlertMessageInput {
  lat: number | null;
  lon: number | null;
  accuracyMeters: number | null;
  startedAt: Date;
  timeZone: string;
  cityName: string;
  /** Optional message the user typed; kept short and appended last. */
  note?: string | null;
  /** Public link a trusted contact can open to follow the SOS while it is active. */
  shareUrl?: string | null;
}

/**
 * The text a contact receives. It says plainly that it is a pilot alert and that
 * emergency services are the right call if someone may be in danger.
 */
export function buildAlertMessage(input: AlertMessageInput): string {
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: input.timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(input.startedAt);

  const lines = [
    'SafePath SOS: someone you are a trusted contact for has asked for help.',
    `Time: ${when} (${input.cityName})`,
  ];

  if (input.lat !== null && input.lon !== null) {
    const accuracy = input.accuracyMeters !== null ? ` (±${Math.round(input.accuracyMeters)} m)` : '';
    lines.push(`Last known location: ${input.lat.toFixed(5)}, ${input.lon.toFixed(5)}${accuracy}`);
    lines.push(`Map: https://www.openstreetmap.org/?mlat=${input.lat}&mlon=${input.lon}#map=17/${input.lat}/${input.lon}`);
  } else {
    lines.push('Location: not available — their phone did not share one.');
  }

  if (input.shareUrl) lines.push(`Live location while the SOS is active: ${input.shareUrl}`);
  if (input.note) lines.push(`Their note: ${input.note}`);

  lines.push('Try calling them now. If they may be in danger, contact emergency services (112 in India).');
  lines.push('This is a SafePath pilot alert, not an emergency service.');
  return lines.join('\n');
}
