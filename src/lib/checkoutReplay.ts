// PostHog session replay on the checkout / payment pages only.
//
// Replay is disabled at init (disable_session_recording: true). It is started
// when the buyer opens a checkout route and stopped as soon as they leave it,
// so browsing, account and ticket pages are never recorded.
// Safe no-op while VITE_POSTHOG_KEY is not set.

import { startSessionReplay, stopSessionReplay } from './monitoring';

/**
 * /checkout (details + payment step), /payment/:id (payment status / OTP),
 * /payment/success, /payment/cancelled, and the free-ticket claim page
 * /billet-offert/:slug.
 */
const REPLAY_ROUTE = /^\/(checkout|payment)(\/|$)|^\/billet-offert\/[^/]+\/?$/;

export function isReplayRoute(pathname: string): boolean {
  return REPLAY_ROUTE.test(pathname);
}

let wanted = false;

/** Call on every route change with the current pathname. */
export function updateCheckoutReplay(pathname: string): void {
  try {
    const shouldRecord = isReplayRoute(pathname);
    if (shouldRecord === wanted) return;
    wanted = shouldRecord;
    if (shouldRecord) startSessionReplay();
    else stopSessionReplay();
  } catch {
    // Replay must never break navigation.
  }
}
