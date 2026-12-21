import { supabase } from './supabase-client';
import {
  runAuthenticatedQuery,
  validateStoredSession,
  withAuthRetry,
  type SessionAuthClient,
  type SessionValidationResult,
} from './sessionLifecycle';

const client = supabase as unknown as SessionAuthClient;

export function validateAppSession(options?: { online?: boolean }): Promise<SessionValidationResult> {
  return validateStoredSession(client, options);
}

export function withAppAuthRetry<T, E = unknown>(
  execute: () => PromiseLike<{ data: T; error: E }>,
  thinksSignedIn = true,
) {
  return withAuthRetry(execute, client, { thinksSignedIn });
}

export function runAppAuthenticatedQuery<T>(
  execute: () => PromiseLike<{ data: T; error: unknown }>,
) {
  return runAuthenticatedQuery(execute, client);
}

export { client as sessionAuthClient };
