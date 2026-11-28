import type { IdentifierKind } from './otp';

export interface CodeDelivery {
  /** `sms`, `dev`, or `none` when nothing could be delivered. */
  channel: 'sms' | 'dev' | 'none';
  ok: boolean;
  detail: string;
}

export interface CodeSender {
  channel: CodeDelivery['channel'];
  send(identifier: string, kind: IdentifierKind, code: string): Promise<CodeDelivery>;
}

/**
 * Development only: the code is returned in the API response and printed to the
 * server log. Never enabled in production, and announced loudly at boot.
 */
export class DevCodeSender implements CodeSender {
  readonly channel = 'dev' as const;

  async send(_identifier: string, _kind: IdentifierKind, code: string): Promise<CodeDelivery> {
    console.warn(`[auth] DEV LOGIN CODE: ${code} (dev delivery is on; set NODE_ENV=production to disable)`);
    return { channel: 'dev', ok: true, detail: 'dev delivery' };
  }
}

export class UnconfiguredCodeSender implements CodeSender {
  readonly channel = 'none' as const;

  constructor(private readonly reason: string) {}

  async send(): Promise<CodeDelivery> {
    return { channel: 'none', ok: false, detail: this.reason };
  }
}

export interface SmsCodeConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export class SmsCodeSender implements CodeSender {
  readonly channel = 'sms' as const;

  constructor(
    private readonly config: SmsCodeConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(identifier: string, _kind: IdentifierKind, code: string): Promise<CodeDelivery> {
    const { sendTwilioSms } = await import('../sos/twilio');
    const delivery = await sendTwilioSms(
      this.config,
      identifier,
      `Your SafePath login code is ${code}. It expires in 10 minutes. If this was not you, ignore it.`,
      { fetchImpl: this.fetchImpl },
    );
    return { channel: 'sms', ok: delivery.ok, detail: delivery.detail };
  }
}

export interface CodeSenderResult {
  sender: CodeSender;
  /** True when the code may be echoed back to the caller (development only). */
  exposeCode: boolean;
}

/**
 * Delivery selection. Email has no provider yet, so email codes only work with dev
 * delivery; that is stated in the error instead of pretending to send a mail.
 */
export function createCodeSender(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): CodeSenderResult {
  const isProduction = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const devEnabled = !isProduction && (env.SAFEPATH_DEV_CODES ?? 'true').trim().toLowerCase() !== 'false';

  const accountSid = (env.TWILIO_ACCOUNT_SID ?? '').trim();
  const authToken = (env.TWILIO_AUTH_TOKEN ?? '').trim();
  const fromNumber = (env.TWILIO_FROM_NUMBER ?? '').trim();
  const smsReady =
    (env.SMS_ENABLED ?? '').trim().toLowerCase() === 'true' && Boolean(accountSid && authToken && fromNumber);

  if (devEnabled) return { sender: new DevCodeSender(), exposeCode: true };
  if (smsReady) {
    return { sender: new SmsCodeSender({ accountSid, authToken, fromNumber }, fetchImpl), exposeCode: false };
  }
  return {
    sender: new UnconfiguredCodeSender(
      'No sign-in channel is configured: set SMS_ENABLED and Twilio credentials for phone codes, or SAFEPATH_DEV_CODES=true outside production',
    ),
    exposeCode: false,
  };
}
