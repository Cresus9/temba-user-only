// Crash reporting with PostHog Error Tracking.
//
// Does nothing unless VITE_POSTHOG_KEY is set at build time: no SDK download,
// no network. When it is set, only exceptions are sent (uncaught errors,
// unhandled promise rejections and errors caught by ErrorBoundary), plus the few
// named checkout funnel events sent through captureEvent (see checkoutAnalytics.ts),
// plus $pageview on every React Router navigation (see pageAnalytics.ts) and
// $pageleave when the visitor leaves the tab.
// Click autocapture, session replay, surveys and heatmaps stay off.
//
// VITE_POSTHOG_HOST must match the region of the PostHog project
// (US: https://us.i.posthog.com, the Temba project; EU: https://eu.i.posthog.com).

import type { PostHog } from 'posthog-js';

const POSTHOG_KEY = (import.meta.env.VITE_POSTHOG_KEY as string | undefined)?.trim();
const POSTHOG_HOST =
  (import.meta.env.VITE_POSTHOG_HOST as string | undefined)?.trim() || 'https://us.i.posthog.com';

function getAppName(): string {
  return 'web';
}

let client: PostHog | null = null;
let started = false;
const queue: Array<(posthog: PostHog) => void> = [];

function withClient(fn: (posthog: PostHog) => void) {
  if (!POSTHOG_KEY) return;
  if (client) {
    try {
      fn(client);
    } catch {
      // Monitoring must never break the app.
    }
    return;
  }
  if (queue.length < 50) queue.push(fn);
}

export function initMonitoring(): void {
  if (!POSTHOG_KEY || started || typeof window === 'undefined') return;
  started = true;

  Promise.all([import('posthog-js'), import('./supabase-client')])
    .then(([{ default: posthog }, { supabase }]) => {
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        defaults: '2026-08-30',
        person_profiles: 'identified_only',
        capture_exceptions: {
          capture_unhandled_errors: true,
          capture_unhandled_rejections: true,
          capture_console_errors: false,
        },
        autocapture: false,
        // SPA pageviews are sent by hand on route change (capturePageview in
        // pageAnalytics.ts). Automatic capture stays off so the first page load
        // and history changes are never counted twice, and the canonical
        // /events/:id -> /e/:slug replace can be skipped.
        capture_pageview: false,
        capture_pageleave: true,
        capture_heatmaps: false,
        capture_dead_clicks: false,
        rageclick: false,
        capture_performance: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_web_experiments: true,
        advanced_disable_feature_flags: true,
      });
      posthog.register({ app: getAppName(), release: __APP_RELEASE__ });
      client = posthog;
      queue.splice(0).forEach((fn) => withClient(fn));

      // Tie crashes to the signed-in account by Supabase user id only
      // (no phone number or email).
      supabase.auth.onAuthStateChange((_event, session) => {
        const userId = session?.user?.id;
        if (userId) {
          if (posthog.get_distinct_id() !== userId) posthog.identify(userId);
        } else if (_event === 'SIGNED_OUT') {
          posthog.reset();
          posthog.register({ app: getAppName(), release: __APP_RELEASE__ });
        }
      });
    })
    .catch(() => {
      // SDK failed to load (offline, blocked): carry on without monitoring.
    });
}

export function captureException(error: unknown, properties?: Record<string, unknown>): void {
  withClient((posthog) => posthog.captureException(error, properties));
}

/** A named product event. Safe no-op when PostHog is not configured. */
export function captureEvent(name: string, properties?: Record<string, unknown>): void {
  withClient((posthog) => posthog.capture(name, properties));
}

/**
 * A $pageview for the current URL. PostHog adds $current_url, $pathname,
 * $referrer / $referring_domain and the utm_* campaign parameters itself, and
 * updates the session entry URL / referrer used by web analytics.
 */
export function capturePageview(properties?: Record<string, unknown>): void {
  withClient((posthog) => posthog.capture('$pageview', properties));
}
