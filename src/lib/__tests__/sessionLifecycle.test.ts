import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SessionExpiredError,
  classifyAuthError,
  clearDeadLocalSession,
  clearStaleAuthStorage,
  createThrottledValidator,
  isHardAuthExpiryError,
  isTransientNetworkError,
  validateStoredSession,
  withAuthRetry,
  type SessionAuthClient,
  type StoredSession,
} from '../sessionLifecycle';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const store = { ...initial };
  return {
    get length() {
      return Object.keys(store).length;
    },
    clear() {
      Object.keys(store).forEach((key) => delete store[key]);
    },
    getItem(key: string) {
      return store[key] ?? null;
    },
    key(index: number) {
      return Object.keys(store)[index] ?? null;
    },
    removeItem(key: string) {
      delete store[key];
    },
    setItem(key: string, value: string) {
      store[key] = value;
    },
  };
}

const liveSession: StoredSession = {
  access_token: 'access',
  refresh_token: 'refresh',
  user: { id: 'user-1' },
};

function mockClient(overrides?: Partial<SessionAuthClient['auth']>): SessionAuthClient {
  return {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: liveSession }, error: null })),
      getUser: vi.fn(async () => ({ data: { user: liveSession.user }, error: null })),
      refreshSession: vi.fn(async () => ({ data: { session: liveSession }, error: null })),
      signOut: vi.fn(async () => ({ error: null })),
      ...overrides,
    },
  };
}

describe('classifyAuthError', () => {
  it('treats revoked or expired credentials as expiry', () => {
    expect(classifyAuthError({ message: 'Invalid Refresh Token: Refresh Token Not Found' })).toBe('expired');
    expect(classifyAuthError({ message: 'refresh_token_not_found' })).toBe('expired');
    expect(classifyAuthError({ message: 'session_not_found' })).toBe('expired');
    expect(classifyAuthError({ message: 'JWT expired' })).toBe('expired');
    expect(classifyAuthError({ message: 'invalid JWT', status: 401 })).toBe('expired');
    expect(classifyAuthError({ code: 'PGRST301', message: 'JWT expired' })).toBe('expired');
    expect(isHardAuthExpiryError({ status: 401, message: 'Unauthorized JWT' })).toBe(true);
  });

  it('treats permission denied as a recoverable auth denial', () => {
    expect(classifyAuthError({ code: '42501', message: 'permission denied for view ticket_details' })).toBe('denied');
  });

  it('never classifies offline or fetch failures as expiry', () => {
    expect(classifyAuthError({ message: 'Failed to fetch' })).toBe('network');
    expect(classifyAuthError({ message: 'NetworkError when attempting to fetch resource.' })).toBe('network');
    expect(classifyAuthError({ name: 'AbortError', message: 'The operation was aborted.' })).toBe('network');
    expect(classifyAuthError({ status: 503, message: 'upstream unavailable' })).toBe('network');
    expect(isTransientNetworkError({ message: 'JWT expired' })).toBe(false);
  });
});

describe('validateStoredSession', () => {
  const originalOnLine = navigator.onLine;

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
  });

  it('keeps the stored session when the Auth server is unreachable', async () => {
    const client = mockClient({
      getUser: vi.fn(async () => ({ data: { user: null }, error: { message: 'Failed to fetch' } })),
    });

    const result = await validateStoredSession(client, { online: true });
    expect(result.status).toBe('unknown');
    expect(client.auth.signOut).not.toHaveBeenCalled();
    expect(client.auth.refreshSession).not.toHaveBeenCalled();
  });

  it('does not sign out while the browser is offline', async () => {
    const client = mockClient({
      getUser: vi.fn(async () => ({ data: { user: null }, error: { message: 'JWT expired' } })),
    });

    const result = await validateStoredSession(client, { online: false });
    expect(result.status).toBe('unknown');
    expect(client.auth.getUser).not.toHaveBeenCalled();
    expect(client.auth.signOut).not.toHaveBeenCalled();
  });

  it('refreshes a stale access token and keeps the buyer signed in', async () => {
    const client = mockClient({
      getUser: vi.fn(async () => ({ data: { user: null }, error: { message: 'JWT expired', status: 401 } })),
      refreshSession: vi.fn(async () => ({ data: { session: liveSession }, error: null })),
    });

    const result = await validateStoredSession(client, { online: true });
    expect(result.status).toBe('valid');
    expect(client.auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(client.auth.signOut).not.toHaveBeenCalled();
  });

  it('clears a revoked refresh token locally', async () => {
    const client = mockClient({
      getUser: vi.fn(async () => ({ data: { user: null }, error: { message: 'JWT expired', status: 401 } })),
      refreshSession: vi.fn(async () => ({
        data: { session: null },
        error: { message: 'Invalid Refresh Token: Refresh Token Not Found' },
      })),
    });

    const result = await validateStoredSession(client, { online: true });
    expect(result.status).toBe('expired');
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

describe('withAuthRetry', () => {
  it('refreshes once and retries the query after an auth error', async () => {
    const client = mockClient();
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied for view ticket_details' } })
      .mockResolvedValueOnce({ data: [{ id: 't1' }], error: null });

    const result = await withAuthRetry(execute, client, { thinksSignedIn: true });
    expect(result.data).toEqual([{ id: 't1' }]);
    expect(client.auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(client.auth.signOut).not.toHaveBeenCalled();
  });

  it('clears the local session when the single refresh fails', async () => {
    const client = mockClient({
      refreshSession: vi.fn(async () => ({
        data: { session: null },
        error: { message: 'refresh_token_not_found' },
      })),
    });
    const execute = vi.fn(async () => ({
      data: null,
      error: { message: 'JWT expired', status: 401 },
    }));

    await expect(withAuthRetry(execute, client, { thinksSignedIn: true })).rejects.toBeInstanceOf(SessionExpiredError);
    expect(client.auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('does not refresh or sign out on a network error', async () => {
    const client = mockClient();
    const execute = vi.fn(async () => ({ data: null, error: { message: 'Failed to fetch' } }));

    const result = await withAuthRetry(execute, client, { thinksSignedIn: true });
    expect(result.error).toEqual({ message: 'Failed to fetch' });
    expect(client.auth.refreshSession).not.toHaveBeenCalled();
    expect(client.auth.signOut).not.toHaveBeenCalled();
  });
});

describe('local cleanup', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('removes leftover Supabase auth keys', () => {
    const storage = memoryStorage({
      'sb-wlyncuwbzhzjafmqozcm-auth-token': '{"access_token":"dead"}',
      'sb-wlyncuwbzhzjafmqozcm-auth-token-code-verifier': 'pkce',
      rememberedEmail: 'awa@example.com',
    });

    clearStaleAuthStorage(storage);
    expect(storage.getItem('sb-wlyncuwbzhzjafmqozcm-auth-token')).toBeNull();
    expect(storage.getItem('sb-wlyncuwbzhzjafmqozcm-auth-token-code-verifier')).toBeNull();
    expect(storage.getItem('rememberedEmail')).toBe('awa@example.com');
  });

  it('signs out locally even if the Auth client throws', async () => {
    localStorage.setItem('sb-test-auth-token', 'dead');
    const client = mockClient({
      signOut: vi.fn(async () => {
        throw new Error('offline');
      }),
    });

    await clearDeadLocalSession(client);
    expect(localStorage.getItem('sb-test-auth-token')).toBeNull();
    expect(sessionStorage.getItem('temba.sessionExpired')).toBe('1');
  });
});

describe('createThrottledValidator', () => {
  it('skips repeat checks inside the throttle window', async () => {
    let now = 1_000;
    const validate = vi.fn(async () => ({ status: 'anonymous' as const, session: null }));
    const throttled = createThrottledValidator(validate, 30_000, () => now);

    await throttled(true);
    now = 10_000;
    const skipped = await throttled();
    expect(skipped).toEqual({ status: 'skipped' });
    expect(validate).toHaveBeenCalledTimes(1);

    now = 40_000;
    await throttled();
    expect(validate).toHaveBeenCalledTimes(2);
  });
});
