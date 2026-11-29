import { API_BASE } from './api';

const AUTH_STORAGE_KEY = 'safepath.auth.v1';
let memoryToken: string | null = null;

/** Bearer session token, stored separately from the device token. */
export function getAuthToken(): string | null {
  if (memoryToken) return memoryToken;
  try {
    const stored = window.localStorage.getItem(AUTH_STORAGE_KEY);
    return stored && /^[a-f0-9]{64}$/.test(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
  try {
    if (token) window.localStorage.setItem(AUTH_STORAGE_KEY, token);
    else window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Storage blocked: the session lasts for this page load only.
  }
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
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
    const payload = (await response.json().catch(() => null)) as {
      message?: string;
      error?: string;
      detail?: string;
    } | null;
    throw new AuthError(
      payload?.message ?? payload?.detail ?? `Request failed (${response.status})`,
      response.status,
      payload?.error ?? 'unknown',
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface RequestCodeResult {
  delivery: 'sms' | 'dev' | 'none';
  expiresAt: string;
  /** Present only when the server is echoing codes for development. */
  devCode?: string;
  warning?: string;
}

export function requestCode(identifier: string): Promise<RequestCodeResult> {
  return request<RequestCodeResult>('/api/auth/request-code', {
    method: 'POST',
    body: JSON.stringify({ identifier }),
  });
}

export interface VerifyResult {
  token: string;
  expiresAt: string;
  adoptedContacts: number;
  user: { id: string; identifier: string; kind: 'email' | 'phone' };
}

export async function verifyCode(identifier: string, code: string): Promise<VerifyResult> {
  const result = await request<VerifyResult>('/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ identifier, code }),
  });
  setAuthToken(result.token);
  return result;
}

export interface MeResult {
  signedIn: boolean;
  user: { id: string; identifier: string | null; displayName: string | null };
}

export async function me(): Promise<MeResult> {
  return request<MeResult>('/api/auth/me');
}

export async function signOut(): Promise<void> {
  try {
    await request<void>('/api/auth/logout', { method: 'POST' });
  } finally {
    setAuthToken(null);
  }
}
