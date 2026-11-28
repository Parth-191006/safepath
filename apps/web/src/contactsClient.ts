import { API_BASE } from './api';
import { AuthError, getAuthToken } from './authClient';

export interface IncomingLink {
  id: string;
  status: 'pending' | 'accepted';
  senderLabel: string;
  createdAt: string;
}

export interface ContactAlert {
  sosId: string;
  senderLabel: string;
  startedAt: string;
  expiresAt: string;
  lastFixAt: string | null;
  location: { lat: number; lon: number } | null;
  sharePath: string;
  acknowledged: boolean;
}

export interface PushConfig {
  enabled: boolean;
  publicKey: string | null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAuthToken();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      cache: 'no-store',
      signal: init.signal ?? AbortSignal.timeout(15_000),
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new AuthError('Could not reach SafePath. Check your connection.', 0, 'network');
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
    throw new AuthError(payload?.message ?? `Request failed (${response.status})`, response.status, payload?.error ?? 'unknown');
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function listIncomingLinks(): Promise<IncomingLink[]> {
  const payload = await request<{ links: IncomingLink[] }>('/api/contact-links');
  return payload.links;
}

export async function respondToLink(id: string, accept: boolean): Promise<IncomingLink[]> {
  const payload = await request<{ links: IncomingLink[] }>(
    `/api/contact-links/${encodeURIComponent(id)}/${accept ? 'accept' : 'decline'}`,
    { method: 'POST' },
  );
  return payload.links;
}

export async function listContactAlerts(): Promise<ContactAlert[]> {
  const payload = await request<{ alerts: ContactAlert[] }>('/api/contact-sos');
  return payload.alerts;
}

export async function acknowledgeAlert(sosId: string): Promise<void> {
  await request<void>(`/api/contact-sos/${encodeURIComponent(sosId)}/ack`, { method: 'POST' });
}

export async function pushConfig(): Promise<PushConfig> {
  return request<PushConfig>('/api/push/config');
}

export async function setDisplayName(displayName: string | null): Promise<string> {
  const payload = await request<{ user: { label: string } }>('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify({ displayName }),
  });
  return payload.user.label;
}

function toArrayBuffer(base64Url: string): ArrayBuffer {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes.buffer as ArrayBuffer;
}

export type SubscribeOutcome = 'subscribed' | 'denied' | 'unsupported' | 'unconfigured' | 'failed';

/**
 * Asks the browser for a push subscription and stores it on the account.
 *
 * Every failure is a named outcome so the UI can say what happened instead of
 * implying alerts are on when they are not.
 */
/**
 * `serviceWorker.ready` never settles when no worker is registered (for example a
 * development build), so it is raced against a deadline instead of hanging the UI.
 */
async function readyWorker(timeoutMs = 4000): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const fallback = new Promise<null>((resolve) => {
    window.setTimeout(() => resolve(null), timeoutMs);
  });
  return Promise.race([navigator.serviceWorker.ready, fallback]);
}

export async function subscribeToPush(): Promise<SubscribeOutcome> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported';
  }

  try {
    const config = await pushConfig();
    if (!config.enabled || !config.publicKey) return 'unconfigured';

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';

    const registration = await readyWorker();
    if (!registration) return 'unsupported';
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: toArrayBuffer(config.publicKey),
      }));

    const json = subscription.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return 'failed';
    await request<void>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }),
    });
    return 'subscribed';
  } catch {
    return 'failed';
  }
}

export interface TestPushResult {
  sent: number;
  failed: number;
}

/** Real push to this account's devices; the only way to confirm the OS notification. */
export async function sendTestPush(): Promise<TestPushResult> {
  return request<TestPushResult>('/api/push/test', { method: 'POST' });
}

export async function pushEnabledHere(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  try {
    const registration = await readyWorker();
    return registration ? Boolean(await registration.pushManager.getSubscription()) : false;
  } catch {
    return false;
  }
}
