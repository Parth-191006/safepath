import { API_BASE } from './api';
import { getAuthToken } from './authClient';

const DEVICE_STORAGE_KEY = 'safepath.device.v1';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

let memoryToken: string | null = null;

/**
 * Pilot identity: a random token kept in localStorage and sent as a header. It is
 * not an account — the server stores only its hash — but it is enough to keep one
 * phone's trusted contacts and SOS sessions separate from another's.
 *
 * If storage is unavailable (private mode, blocked cookies) the token lives for
 * this page load only, and the user is warned that contacts may disappear.
 */
export function deviceToken(): string {
  try {
    const stored = window.localStorage.getItem(DEVICE_STORAGE_KEY);
    if (stored && TOKEN_PATTERN.test(stored)) return stored;
    const created = createToken();
    window.localStorage.setItem(DEVICE_STORAGE_KEY, created);
    return created;
  } catch {
    if (!memoryToken) memoryToken = createToken();
    return memoryToken;
  }
}

export function deviceStorageAvailable(): boolean {
  try {
    window.localStorage.setItem('safepath.probe', '1');
    window.localStorage.removeItem('safepath.probe');
    return true;
  } catch {
    return false;
  }
}

function createToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface TrustedContact {
  id: string;
  name: string;
  phone: string;
  relationship: string | null;
  createdAt: string;
}

export interface SosSession {
  id: string;
  /** Opaque token behind the public /share/<token> link. Owner-only field. */
  token: string;
  status: 'active' | 'cancelled' | 'expired';
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  lastLat: number | null;
  lastLon: number | null;
  lastFixAt: string | null;
}

export interface SosNotification {
  contactId: string | null;
  contactName: string;
  contactPhone: string;
  channel: string;
  status: 'sent' | 'failed' | 'skipped';
  detail: string | null;
}

export interface SosAck {
  contactName: string;
  at: string;
}

export interface SosResult {
  /** False means nobody was actually told. The UI must show that loudly. */
  delivered: boolean;
  /** Linked contacts who pressed "I've seen it". */
  acks?: SosAck[];
  summary: { contacts: number; delivered: number; failed: number; skipped: number; channel: string };
  session: SosSession;
  shareToken: string;
  sharePath: string;
  shareUrl: string;
  notifications: SosNotification[];
}

export class SosApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'SosApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const authToken = getAuthToken();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      // A hung request must fail loudly, not leave the user on "Sending…".
      signal: init.signal ?? AbortSignal.timeout(15_000),
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        'x-safepath-device': deviceToken(),
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new SosApiError('Could not reach SafePath. No alert was sent.', 0, 'network');
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
    throw new SosApiError(payload?.message ?? `Request failed (${response.status})`, response.status, payload?.error ?? 'unknown');
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function listContacts(): Promise<TrustedContact[]> {
  const payload = await request<{ contacts: TrustedContact[] }>('/api/contacts');
  return payload.contacts;
}

export async function addContact(input: { name: string; phone: string }): Promise<TrustedContact> {
  const payload = await request<{ contact: TrustedContact }>('/api/contacts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return payload.contact;
}

export async function removeContact(id: string): Promise<void> {
  await request<void>(`/api/contacts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function sendSos(input: {
  location?: { lat: number; lon: number; accuracy?: number };
  note?: string;
}): Promise<SosResult> {
  return request<SosResult>('/api/sos', { method: 'POST', body: JSON.stringify(input) });
}

export async function activeSos(): Promise<{
  session: SosSession | null;
  notifications: SosNotification[];
  acks: SosAck[];
}> {
  const payload = await request<{ session: SosSession | null; notifications: SosNotification[]; acks?: SosAck[] }>(
    '/api/sos/active',
  );
  return { session: payload.session, notifications: payload.notifications, acks: payload.acks ?? [] };
}

export async function updateSosLocation(
  id: string,
  location: { lat: number; lon: number; accuracy?: number },
): Promise<SosSession> {
  const payload = await request<{ session: SosSession }>(`/api/sos/${encodeURIComponent(id)}/location`, {
    method: 'POST',
    body: JSON.stringify(location),
  });
  return payload.session;
}

export async function cancelSos(
  id: string,
): Promise<{ session: SosSession; notifications: SosNotification[]; acks?: SosAck[] }> {
  return request<{ session: SosSession; notifications: SosNotification[]; acks?: SosAck[] }>(
    `/api/sos/${encodeURIComponent(id)}/cancel`,
    { method: 'POST' },
  );
}

export type PositionResult =
  | { status: 'ok'; location: { lat: number; lon: number; accuracy?: number } }
  | { status: 'denied' }
  | { status: 'unavailable' };

/**
 * Never rejects, and never blocks the alert: an SOS goes out even when the phone
 * cannot say where it is. The deadline is enforced here because a pending browser
 * permission prompt can ignore the geolocation API's own timeout and hang forever.
 */
export function currentPosition(timeoutMs = 4000): Promise<PositionResult> {
  if (!('geolocation' in navigator)) return Promise.resolve({ status: 'unavailable' });

  const fix = new Promise<PositionResult>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const accuracy = Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : undefined;
        resolve({
          status: 'ok',
          location: { lat: position.coords.latitude, lon: position.coords.longitude, ...(accuracy !== undefined ? { accuracy } : {}) },
        });
      },
      (error) => resolve({ status: error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable' }),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30_000 },
    );
  });

  const deadline = new Promise<PositionResult>((resolve) => {
    window.setTimeout(() => resolve({ status: 'unavailable' }), timeoutMs);
  });

  return Promise.race([fix, deadline]);
}
