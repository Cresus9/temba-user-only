// Page-level product analytics for PostHog (visitors, pageviews, top pages,
// referrers / UTMs, and the event page -> checkout -> order funnel).
//
// Safe no-op while VITE_POSTHOG_KEY is not set (monitoring does nothing then).
// Only ids already on the page are sent: no phone number, no e-mail, no name,
// and never a guest ticket token.

import { captureEvent, capturePageview } from './monitoring';

const EVENT_ROUTE = /^\/(e|event|events)\/[^/]+\/?$/;
const CANONICAL_EVENT_ROUTE = /^\/e\/[^/]+\/?$/;

/**
 * Old event URLs (/events/:id, /event/:id, /e/:uuid) are replaced by the
 * canonical /e/:slug right after the event loads. That replace is the same
 * visit, not a second page view.
 */
export function isCanonicalEventRedirect(
  previousPathname: string | null,
  pathname: string,
  navigationType: string,
): boolean {
  return (
    navigationType === 'REPLACE' &&
    previousPathname !== null &&
    previousPathname !== pathname &&
    EVENT_ROUTE.test(previousPathname) &&
    CANONICAL_EVENT_ROUTE.test(pathname)
  );
}

let lastPathname: string | null = null;

/**
 * Send one $pageview per route (pathname) change, including the first load.
 * Query-only changes (filters, ?r= codes) are not counted as new page views.
 */
export function trackRoutePageview(pathname: string, navigationType: string): void {
  try {
    const previous = lastPathname;
    if (previous === pathname) return;
    lastPathname = pathname;
    if (isCanonicalEventRedirect(previous, pathname, navigationType)) return;
    capturePageview(previous ? { $prev_pageview_pathname: previous } : undefined);
  } catch {
    // Analytics must never break navigation.
  }
}

const sentEventViews = new Set<string>();

/**
 * event_page_viewed once per event per page load, with the event id and slug
 * already loaded by the event page. Waits for the canonical /e/ URL so the
 * redirect from an old URL does not count twice.
 */
export function trackEventPageViewed(args: {
  pathname: string;
  eventId?: string | null;
  slug?: string | null;
  title?: string | null;
}): void {
  try {
    const { pathname, eventId } = args;
    if (!eventId || !CANONICAL_EVENT_ROUTE.test(pathname)) return;
    if (sentEventViews.has(eventId)) return;
    sentEventViews.add(eventId);
    const props: Record<string, string> = { event_id: eventId, funnel: 'checkout' };
    if (args.slug) props.slug = String(args.slug).slice(0, 120);
    if (args.title) props.event_title = String(args.title).slice(0, 120);
    captureEvent('event_page_viewed', props);
  } catch {
    // Analytics must never break the event page.
  }
}

const ORDER_DONE_PREFIX = 'temba_ph_order_completed:';
const sentOrders = new Set<string>();

function orderAlreadySent(orderId: string): boolean {
  if (sentOrders.has(orderId)) return true;
  try {
    return localStorage.getItem(ORDER_DONE_PREFIX + orderId) !== null;
  } catch {
    return false;
  }
}

function rememberOrderSent(orderId: string): void {
  sentOrders.add(orderId);
  try {
    localStorage.setItem(ORDER_DONE_PREFIX + orderId, '1');
  } catch {
    // ignore storage failures
  }
}

/**
 * order_completed once per order, when the buyer reaches a confirmed ticket
 * page (payment confirmed, booking confirmation, guest tickets). Revisiting
 * the ticket page later does not count again (remembered in localStorage).
 */
export function trackOrderCompleted(args: {
  orderId?: string | null;
  eventId?: string | null;
  amount?: number | null;
  currency?: string | null;
  numItems?: number | null;
  source: 'payment_status' | 'booking_confirmation' | 'guest_tickets';
}): void {
  try {
    const orderId = args.orderId?.trim();
    if (!orderId || orderAlreadySent(orderId)) return;
    rememberOrderSent(orderId);
    const props: Record<string, string | number> = {
      order_id: orderId.slice(0, 80),
      source: args.source,
      funnel: 'checkout',
    };
    // A joined guest ticket can carry the order id where the event id is expected.
    if (args.eventId && args.eventId !== orderId) props.event_id = String(args.eventId).slice(0, 80);
    if (args.amount != null && Number.isFinite(Number(args.amount))) props.amount = Number(args.amount);
    if (args.currency) props.currency = String(args.currency).slice(0, 8);
    if (args.numItems != null && Number.isFinite(Number(args.numItems))) props.num_items = Number(args.numItems);
    captureEvent('order_completed', props);
  } catch {
    // Analytics must never break the confirmation page.
  }
}
