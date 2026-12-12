// Checkout funnel events for PostHog (where do buyers drop off?).
//
// Safe no-op while VITE_POSTHOG_KEY is not set (captureEvent does nothing then).
// Only the whitelisted, non-personal fields below are ever sent: no phone number,
// no e-mail, no name, no OTP, no card data.

import { captureEvent } from './monitoring';

export type CheckoutEventName =
  | 'checkout_started'
  | 'payment_method_selected'
  | 'payment_otp_invalid'
  | 'payment_submitted'
  | 'payment_failed';

const ALLOWED = ['event_id', 'method', 'provider', 'amount', 'currency', 'error_code', 'error_kind', 'stage', 'reason'] as const;

export function trackCheckoutEvent(name: CheckoutEventName, props: Partial<Record<(typeof ALLOWED)[number], string | number | boolean | null | undefined>> = {}): void {
  try {
    const safe: Record<string, string | number | boolean> = { funnel: 'checkout' };
    for (const key of ALLOWED) {
      const v = props[key];
      if (v === undefined || v === null) continue;
      safe[key] = typeof v === 'string' ? v.slice(0, 80) : v;
    }
    captureEvent(name, safe);
  } catch {
    // Analytics must never break checkout.
  }
}
