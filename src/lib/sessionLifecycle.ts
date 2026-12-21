/**
 * Session expiry / recovery helpers.
 *
 * Distinguishes a dead Supabase session (revoked refresh token, expired JWT)
 * from a transient network failure so a buyer on a spotty connection is never
 * signed out by mistake.
 */

export const SESSION_EXPIRED_STORAGE_KEY = 'temba.sessionExpired';
export const SESSION_VALIDATE_THROTTLE_MS = 30_000;

export type AuthErrorKind = 'expired' | 'denied' | 'network' | 'other';

export type SessionAuthClient = {
  auth: {
    getSession: () => Promise<{ data: { session: StoredSession | null }; error: unknown }>;
    getUser: () => Promise<{ data: { user: unknown | null }; error: unknown }>;
    refreshSession: () => Promise<{ data: { session: StoredSession | null }; error: unknown }>;
    signOut: (options?: { scope?: 'global' | 'local' | 'others' }) => Promise<{ error: unknown }>;
  };
};

export type StoredSession = {
  access_token?: string;
  refresh_token?: string;
  user?: { id?: string } | null;
  expires_at?: number;
};

export type SessionValidationResult =
  | { status: 'anonymous'; session: null }
  | { status: 'valid'; session: StoredSession }
  | { status: 'expired'; session: null }
  | { status: 'unknown'; session: StoredSession | null };

export class SessionExpiredError extends Error {
  readonly code = 'SESSION_EXPIRED';

  constructor() {
    super('Votre session a expiré');
    this.name = 'SessionExpiredError';
  }
}

type Listener = () => void;
const expiredListeners = new Set<Listener>();

export function onSessionExpired(listener: Listener): () => void {
  expiredListeners.add(listener);
  return () => {
    expiredListeners.delete(listener);
  };
}

function notifySessionExpired() {
  expiredListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* listener errors must not break recovery */
    }
  });
}

export function isSessionExpiredError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; code?: string };
  return e.name === 'SessionExpiredError' || e.code === 'SESSION_EXPIRED';
}

export function readSessionExpiredFlag(): boolean {
  try {
    return sessionStorage.getItem(SESSION_EXPIRED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markSessionExpiredFlag() {
  try {
    sessionStorage.setItem(SESSION_EXPIRED_STORAGE_KEY, '1');
  } catch {
    /* private mode */
  }
}

export function clearSessionExpiredFlag() {
  try {
    sessionStorage.removeItem(SESSION_EXPIRED_STORAGE_KEY);
  } catch {
    /* private mode */
  }
}

function collectErrorText(error: unknown): string {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (typeof error !== 'object') return String(error);

  const e = error as Record<string, unknown>;
  const parts = [
    e.name,
    e.message,
    e.code,
    e.error,
    e.error_description,
    e.details,
    e.hint,
    e.status,
    e.statusCode,
    e.msg,
  ];

  if (e.error && typeof e.error === 'object') {
    parts.push(collectErrorText(e.error));
  }
  if (e.cause) parts.push(collectErrorText(e.cause));

  return parts
    .filter((part) => part != null && part !== '')
    .map((part) => String(part))
    .join(' ');
}

function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { status?: unknown; statusCode?: unknown };
  const raw = e.status ?? e.statusCode;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

const NETWORK_PATTERNS = [
  'failed to fetch',
  'networkerror',
  'network request failed',
  'network error',
  'fetch failed',
  'load failed',
  'err_internet_disconnected',
  'err_network',
  'err_connection',
  'econnrefused',
  'enotfound',
  'etimedout',
  'timeout',
  'aborted',
  'aborterror',
  'the internet connection appears to be offline',
  'offline',
];

const EXPIRED_PATTERNS = [
  'invalid refresh token',
  'refresh_token_not_found',
  'refresh token not found',
  'session_not_found',
  'session not found',
  'auth session missing',
  'jwt expired',
  'invalid jwt',
  'invalid claim',
  'invalid_grant',
  'token is expired',
  'token has expired',
  'pgrst301',
  'jwt expired',
];

const DENIED_PATTERNS = [
  '42501',
  'permission denied',
  'pgrst301',
];

export function isTransientNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!error) return false;

  const status = errorStatus(error);
  if (status === 0 || status === 502 || status === 503 || status === 504) return true;

  const text = collectErrorText(error).toLowerCase();
  if (!text) return false;
  return NETWORK_PATTERNS.some((pattern) => text.includes(pattern));
}

export function isHardAuthExpiryError(error: unknown): boolean {
  if (!error || isTransientNetworkError(error)) return false;
  const status = errorStatus(error);
  const text = collectErrorText(error).toLowerCase();

  if (EXPIRED_PATTERNS.some((pattern) => text.includes(pattern))) return true;
  if (status === 401 && (text.includes('jwt') || text.includes('unauthorized') || text.includes('invalid') || text.includes('expired'))) {
    return true;
  }
  if (text.includes('401') && (text.includes('jwt') || text.includes('unauthorized'))) return true;
  return false;
}

export function isPermissionDeniedError(error: unknown): boolean {
  if (!error || isTransientNetworkError(error)) return false;
  const text = collectErrorText(error).toLowerCase();
  return DENIED_PATTERNS.some((pattern) => text.includes(pattern));
}

/** Auth-expiry or RLS denial that a zombie session commonly produces. */
export function isAuthRecoveryError(error: unknown): boolean {
  return isHardAuthExpiryError(error) || isPermissionDeniedError(error);
}

export function classifyAuthError(error: unknown): AuthErrorKind {
  if (isTransientNetworkError(error)) return 'network';
  if (isHardAuthExpiryError(error)) return 'expired';
  if (isPermissionDeniedError(error)) return 'denied';
  return 'other';
}

export function friendlyAuthMessage(error: unknown, fallback: string): string {
  if (isSessionExpiredError(error) || isHardAuthExpiryError(error)) {
    return 'Votre session a expiré';
  }
  if (isPermissionDeniedError(error)) {
    return fallback;
  }
  if (isTransientNetworkError(error)) {
    return 'Connexion impossible pour le moment. Vérifiez votre réseau et réessayez.';
  }
  const text = collectErrorText(error);
  if (/permission denied|jwt|pgrst|42501|401/i.test(text)) return fallback;
  return fallback;
}

export function clearStaleAuthStorage(storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage) {
  if (!storage) return;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    if (
      key === 'supabase.auth.token' ||
      (key.startsWith('sb-') && key.includes('auth-token'))
    ) {
      keys.push(key);
    }
  }
  keys.forEach((key) => storage.removeItem(key));
}

export async function clearDeadLocalSession(client: SessionAuthClient): Promise<void> {
  try {
    await client.auth.signOut({ scope: 'local' });
  } catch {
    /* still wipe leftover storage below */
  }
  clearStaleAuthStorage();
  markSessionExpiredFlag();
  notifySessionExpired();
}

export async function validateStoredSession(
  client: SessionAuthClient,
  options?: { online?: boolean },
): Promise<SessionValidationResult> {
  const online = options?.online ?? (typeof navigator === 'undefined' ? true : navigator.onLine);

  let session: StoredSession | null = null;
  try {
    const { data, error } = await client.auth.getSession();
    if (error && isTransientNetworkError(error)) {
      return { status: 'unknown', session: data?.session ?? null };
    }
    session = data?.session ?? null;
  } catch (error) {
    if (isTransientNetworkError(error) || !online) {
      return { status: 'unknown', session: null };
    }
    if (isHardAuthExpiryError(error)) {
      await clearDeadLocalSession(client);
      return { status: 'expired', session: null };
    }
    return { status: 'unknown', session: null };
  }

  if (!session) return { status: 'anonymous', session: null };

  // Spotty connections: keep the local session rather than signing the buyer out.
  if (!online) return { status: 'unknown', session };

  try {
    const { data, error } = await client.auth.getUser();
    if (!error && data?.user) {
      return { status: 'valid', session };
    }

    if (error && isTransientNetworkError(error)) {
      return { status: 'unknown', session };
    }

    // Access token may be stale while the refresh token is still good.
    let refreshed: { data: { session: StoredSession | null }; error: unknown };
    try {
      refreshed = await client.auth.refreshSession();
    } catch (refreshError) {
      if (isTransientNetworkError(refreshError) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        return { status: 'unknown', session };
      }
      if (isHardAuthExpiryError(refreshError) || isHardAuthExpiryError(error)) {
        await clearDeadLocalSession(client);
        return { status: 'expired', session: null };
      }
      return { status: 'unknown', session };
    }

    if (!refreshed.error && refreshed.data?.session) {
      return { status: 'valid', session: refreshed.data.session };
    }

    if (refreshed.error && isTransientNetworkError(refreshed.error)) {
      return { status: 'unknown', session };
    }

    // Only sign out when Auth confirms the refresh/session is dead.
    if (isHardAuthExpiryError(error) || isHardAuthExpiryError(refreshed.error) || (!refreshed.error && !refreshed.data?.session)) {
      await clearDeadLocalSession(client);
      return { status: 'expired', session: null };
    }

    return { status: 'unknown', session };
  } catch (error) {
    if (isTransientNetworkError(error) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { status: 'unknown', session };
    }
    if (isHardAuthExpiryError(error)) {
      try {
        const refreshed = await client.auth.refreshSession();
        if (!refreshed.error && refreshed.data?.session) {
          return { status: 'valid', session: refreshed.data.session };
        }
        if (refreshed.error && isTransientNetworkError(refreshed.error)) {
          return { status: 'unknown', session };
        }
      } catch (refreshError) {
        if (isTransientNetworkError(refreshError)) {
          return { status: 'unknown', session };
        }
      }
      await clearDeadLocalSession(client);
      return { status: 'expired', session: null };
    }
    return { status: 'unknown', session };
  }
}

export function createThrottledValidator(
  validate: () => Promise<SessionValidationResult>,
  intervalMs = SESSION_VALIDATE_THROTTLE_MS,
  now: () => number = () => Date.now(),
) {
  let lastRun = 0;
  let inFlight: Promise<SessionValidationResult> | null = null;

  return async (force = false): Promise<SessionValidationResult | { status: 'skipped' }> => {
    const t = now();
    if (!force && t - lastRun < intervalMs) return { status: 'skipped' };
    if (inFlight) return inFlight;
    lastRun = t;
    inFlight = validate().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

export async function withAuthRetry<T, E = unknown>(
  execute: () => PromiseLike<{ data: T; error: E }>,
  client: SessionAuthClient,
  options?: { thinksSignedIn?: boolean },
): Promise<{ data: T; error: E }> {
  const thinksSignedIn = options?.thinksSignedIn ?? true;
  const first = await execute();
  if (!first.error || !thinksSignedIn || !isAuthRecoveryError(first.error)) {
    return first;
  }

  let session: StoredSession | null = null;
  try {
    const current = await client.auth.getSession();
    session = current.data?.session ?? null;
  } catch (error) {
    if (isTransientNetworkError(error)) return first;
  }

  if (!session) return first;

  let refreshed: { data: { session: StoredSession | null }; error: unknown };
  try {
    refreshed = await client.auth.refreshSession();
  } catch (error) {
    if (isTransientNetworkError(error)) return first;
    if (isHardAuthExpiryError(error) || isAuthRecoveryError(first.error)) {
      await clearDeadLocalSession(client);
      throw new SessionExpiredError();
    }
    return first;
  }

  if (refreshed.error && isTransientNetworkError(refreshed.error)) {
    return first;
  }

  if (refreshed.error || !refreshed.data?.session) {
    if (refreshed.error && isTransientNetworkError(refreshed.error)) {
      return first;
    }
    if (refreshed.error && classifyAuthError(refreshed.error) === 'other' && !isHardAuthExpiryError(first.error)) {
      // Refresh failed for a non-auth reason: do not sign the buyer out.
      return first;
    }
    await clearDeadLocalSession(client);
    throw new SessionExpiredError();
  }

  const second = await execute();
  if (second.error && isHardAuthExpiryError(second.error)) {
    await clearDeadLocalSession(client);
    throw new SessionExpiredError();
  }
  // After a successful refresh, a remaining 42501 is a real RLS denial, not a zombie session.
  return second;
}

export async function runAuthenticatedQuery<T>(
  execute: () => PromiseLike<{ data: T; error: unknown }>,
  client: SessionAuthClient,
): Promise<T> {
  const result = await withAuthRetry(execute, client, { thinksSignedIn: true });
  if (result.error) throw result.error;
  return result.data;
}
