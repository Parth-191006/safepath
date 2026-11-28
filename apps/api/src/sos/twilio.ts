import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export interface SmsDelivery {
  ok: boolean;
  detail: string;
  /** Provider id, needed to correlate delivery callbacks. */
  messageSid?: string;
}

export interface SendSmsOptions {
  statusCallbackUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Sends one SMS through Twilio's REST API.
 *
 * The caller decides what "ok" means for the user; this function only reports what
 * the provider said. Nothing here logs the message body or the recipient number.
 */
export async function sendTwilioSms(
  config: TwilioConfig,
  to: string,
  body: string,
  options: SendSmsOptions = {},
): Promise<SmsDelivery> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`;
  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64');
  const form = new URLSearchParams({ To: to, From: config.fromNumber, Body: body });
  if (options.statusCallbackUrl) form.set('StatusCallback', options.statusCallbackUrl);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
  } catch {
    return { ok: false, detail: 'Could not reach the SMS provider' };
  }

  if (response.ok) {
    const payload = (await response.json().catch(() => null)) as { sid?: string } | null;
    return { ok: true, detail: 'accepted by Twilio', ...(payload?.sid ? { messageSid: payload.sid } : {}) };
  }

  // Provider error bodies can echo the destination number; keep details generic.
  if (response.status === 401 || response.status === 403) {
    return { ok: false, detail: 'SMS provider rejected the credentials' };
  }
  if (response.status === 429) return { ok: false, detail: 'SMS provider rate limit hit' };
  return { ok: false, detail: `SMS provider responded ${response.status}` };
}

/**
 * Validates Twilio's `X-Twilio-Signature`: base64(HMAC-SHA1(authToken, url + sorted
 * key/value pairs)). Without this anyone could POST fake "delivered" statuses.
 */
export function verifyTwilioSignature(
  url: string,
  params: Record<string, string>,
  authToken: string,
  signature: string,
): boolean {
  if (!authToken || !signature) return false;
  const payload = Object.keys(params)
    .sort()
    .reduce((accumulator, key) => accumulator + key + (params[key] ?? ''), url);
  const expected = createHmac('sha1', authToken).update(Buffer.from(payload, 'utf8')).digest('base64');

  const given = Buffer.from(signature);
  const ours = Buffer.from(expected);
  if (given.length !== ours.length) return false;
  return timingSafeEqual(given, ours);
}

/** Twilio statuses that mean "this message will not be delivered". */
export function isFailureStatus(status: string): boolean {
  return status === 'failed' || status === 'undelivered';
}
