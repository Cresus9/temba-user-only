/** Meta Pixel "Temba". The server Purchase uses the same order id as eventID. */
export const META_PIXEL_ID = '1646664936924509';

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[];
  loaded?: boolean;
  version?: string;
  push?: Fbq;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    /** Path already sent as PageView by the snippet in index.html or the last route effect. */
    __tembaFbPath?: string;
  }
}

const PURCHASE_PREFIX = 'temba_fbq_purchase_';
const ORDER_PREFIX = 'temba_fbq_order_';

export interface MetaOrderContext {
  orderId: string;
  eventId: string;
  value: number;
  currency: string;
  numItems: number;
  /** Ticket type ids in the order. Purchase uses them as content_ids, like IC and ATC. */
  contentIds?: string[];
}

export function currencyCode(currency?: string | null): string {
  const code = (currency || 'XOF').trim().toUpperCase();
  return code === 'FCFA' || code === 'CFA' ? 'XOF' : code;
}

/** XOF has no decimals. Other currencies keep two. */
export function moneyAmount(value: number, currency: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  if (currencyCode(currency) === 'XOF') return Math.round(amount);
  return Math.round(amount * 100) / 100;
}

/** Only the production site reports to Meta. Netlify previews, deploy previews and localhost stay silent. */
export const META_TRACKED_HOSTS = ['tembas.com', 'www.tembas.com'];

export function isMetaTrackedHost(hostname?: string | null): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')).trim().toLowerCase();
  return META_TRACKED_HOSTS.includes(host);
}

function fbq(): Fbq | null {
  if (typeof window === 'undefined' || typeof window.fbq !== 'function') return null;
  if (!isMetaTrackedHost()) return null;
  return window.fbq;
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

const FBC_MAX_AGE_S = 90 * 24 * 60 * 60;

function fbclidFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const id = new URLSearchParams(window.location.search).get('fbclid');
    return id && /^[\w.-]{1,500}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Landing from a Facebook or Instagram ad with ?fbclid= and no _fbc cookie (in-app browsers often
 * block the Pixel's own cookie): set _fbc = fb.1.<ms>.<fbclid>, first-party, 90 days.
 * The same snippet runs in index.html before the Pixel loads.
 */
export function ensureFbcCookie(): string | undefined {
  if (typeof document === 'undefined' || !isMetaTrackedHost()) return undefined;
  const existing = readCookie('_fbc');
  if (existing) return existing;
  const fbclid = fbclidFromUrl();
  if (!fbclid) return undefined;
  const value = `fb.1.${Date.now()}.${fbclid}`;
  try {
    document.cookie = `_fbc=${encodeURIComponent(value)}; max-age=${FBC_MAX_AGE_S}; path=/; domain=.tembas.com; SameSite=Lax; Secure`;
  } catch {
    /* cookies blocked */
  }
  return value;
}

/** First-party Meta cookies and the browser user agent. Sent with the payment so the webhook can match the browser Purchase. */
export function metaBrowserMatch(): { fbp?: string; fbc?: string; client_user_agent?: string } {
  // Previews share the production backend: send no Meta data from them.
  if (!isMetaTrackedHost()) return {};
  const fbp = readCookie('_fbp');
  const fbc = readCookie('_fbc') || ensureFbcCookie();
  const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '').slice(0, 512) : '';
  return {
    ...(fbp ? { fbp } : {}),
    ...(fbc ? { fbc } : {}),
    ...(ua ? { client_user_agent: ua } : {}),
  };
}

export function trackPageView(pathname: string) {
  const pixel = fbq();
  if (!pixel || !pathname) return;
  // Ticket links carry a secret token in the path: never send it to Meta.
  if (pathname.startsWith('/t/')) return;
  if (window.__tembaFbPath === pathname) return;
  window.__tembaFbPath = pathname;
  pixel('track', 'PageView');
}

const recentViews = new Map<string, number>();

export function trackViewContent(args: { eventId: string; value: number; currency?: string | null }) {
  const pixel = fbq();
  if (!pixel || !args.eventId) return;
  const currency = currencyCode(args.currency);
  const value = moneyAmount(args.value, currency);
  // Canonical /e/:uuid → /e/:slug remounts the page. Send one ViewContent for that open.
  const now = Date.now();
  const prev = recentViews.get(args.eventId);
  if (prev && now - prev < 2500) return;
  recentViews.set(args.eventId, now);
  pixel('track', 'ViewContent', {
    content_ids: [args.eventId],
    content_type: 'product',
    value,
    currency,
  });
}

/**
 * InitiateCheckout once per event per browser session. The eventID is created once per session
 * and event, so a repeat (remount, quantity change) never counts twice.
 */
export function trackInitiateCheckout(args: {
  eventId: string;
  value: number;
  currency?: string | null;
  numItems: number;
  /** Ticket type ids in the cart. */
  contentIds?: string[];
}) {
  const pixel = fbq();
  if (!pixel || !args.eventId) return;
  const currency = currencyCode(args.currency);
  const value = moneyAmount(args.value, currency);
  const numItems = Math.max(0, Math.round(Number(args.numItems) || 0));
  const sessionKey = `temba_fbq_ic_${args.eventId}`;
  let eventID = `ic_${args.eventId}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  try {
    const existing = sessionStorage.getItem(sessionKey);
    if (existing) return;
    sessionStorage.setItem(sessionKey, eventID);
  } catch {
    /* private mode — still send */
  }
  const ids = (args.contentIds ?? []).filter(Boolean);
  pixel(
    'track',
    'InitiateCheckout',
    {
      content_ids: ids.length ? ids : [args.eventId],
      content_type: 'product',
      value,
      currency,
      num_items: numItems,
    },
    { eventID },
  );
}

/**
 * AddToCart when a ticket is added or its quantity goes up.
 * Once per ticket type and quantity level per page open: going 1 → 0 → 1 does not send twice.
 */
const cartHighWater = new Map<string, number>();

export function resetAddToCartMemory() {
  cartHighWater.clear();
}

/** Record a starting quantity (page preselect) so the first AddToCart is only a later user tap. */
export function primeAddToCart(eventId: string, ticketTypeId: string, quantity: number) {
  if (!eventId || !ticketTypeId) return;
  const next = Math.max(0, Math.round(Number(quantity) || 0));
  const key = `${eventId}:${ticketTypeId}`;
  const reported = cartHighWater.get(key) ?? 0;
  if (next > reported) cartHighWater.set(key, next);
}

export function trackAddToCart(args: {
  eventId: string;
  ticketTypeId: string;
  /** Price of one ticket. */
  unitPrice: number;
  /** New quantity of this tier after the tap. */
  quantity: number;
  currency?: string | null;
  /** Dates in the order: the same quantity is bought for each one. Default 1. */
  lines?: number;
}): boolean {
  if (!args.eventId || !args.ticketTypeId) return false;
  const quantity = Math.max(0, Math.round(Number(args.quantity) || 0));
  const key = `${args.eventId}:${args.ticketTypeId}`;
  const reported = cartHighWater.get(key) ?? 0;
  if (quantity <= reported) return false;
  const pixel = fbq();
  if (!pixel) return false;
  cartHighWater.set(key, quantity);
  const currency = currencyCode(args.currency);
  // Only what this tap added, never the whole cart.
  const added = (quantity - reported) * Math.max(1, Math.round(Number(args.lines) || 1));
  pixel('track', 'AddToCart', {
    content_ids: [args.ticketTypeId],
    content_type: 'product',
    value: moneyAmount(Number(args.unitPrice) * added, currency),
    currency,
    num_items: added,
  });
  return true;
}

/** Same-browser copy of the checkout total, so Purchase can use it after the payment redirect. */
export function rememberMetaOrder(ctx: MetaOrderContext) {
  if (!ctx.orderId || !ctx.eventId) return;
  try {
    const payload: MetaOrderContext = {
      orderId: ctx.orderId,
      eventId: ctx.eventId,
      value: moneyAmount(ctx.value, currencyCode(ctx.currency)),
      currency: currencyCode(ctx.currency),
      numItems: Math.max(1, Math.round(Number(ctx.numItems) || 1)),
      ...(ctx.contentIds?.length ? { contentIds: ctx.contentIds.filter(Boolean) } : {}),
    };
    localStorage.setItem(ORDER_PREFIX + ctx.orderId, JSON.stringify(payload));
  } catch {
    /* private mode */
  }
}

export function readMetaOrder(orderId: string): MetaOrderContext | null {
  try {
    const raw = localStorage.getItem(ORDER_PREFIX + orderId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MetaOrderContext;
    if (!parsed?.eventId || !Number.isFinite(Number(parsed.value))) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Fire Purchase once per order. eventID is the order id so a later server event can dedupe.
 * A joined ticket whose event id is actually the order id (guest mapping) is ignored.
 */
const PURCHASE_WINDOW_MS = 6 * 60 * 60 * 1000;

export function trackPurchase(args: {
  orderId: string;
  eventId?: string | null;
  value?: number | null;
  currency?: string | null;
  numItems?: number | null;
  createdAt?: string | null;
}) {
  const pixel = fbq();
  if (!pixel || !args.orderId) return;
  try {
    if (localStorage.getItem(PURCHASE_PREFIX + args.orderId)) return;
  } catch {
    /* still try to send */
  }

  const remembered = readMetaOrder(args.orderId);
  if (!remembered && args.createdAt) {
    const age = Date.now() - new Date(args.createdAt).getTime();
    if (Number.isFinite(age) && age > PURCHASE_WINDOW_MS) return;
  }
  const joinedId = args.eventId && args.eventId !== args.orderId ? args.eventId : null;
  const eventId = joinedId || remembered?.eventId;
  const passed = args.value != null && Number.isFinite(Number(args.value)) ? Number(args.value) : null;
  const rawValue = passed != null && passed > 0
    ? passed
    : (remembered && remembered.value > 0 ? remembered.value : passed);
  if (!eventId || rawValue == null || !Number.isFinite(Number(rawValue))) return;

  const currency = currencyCode(args.currency || remembered?.currency);
  const numItems = Math.max(
    1,
    Math.round(Number(args.numItems ?? remembered?.numItems) || 1),
  );

  try {
    localStorage.setItem(PURCHASE_PREFIX + args.orderId, '1');
  } catch {
    /* ignore */
  }

  pixel(
    'track',
    'Purchase',
    {
      value: moneyAmount(rawValue, currency),
      currency,
      content_ids: remembered?.contentIds?.length ? remembered.contentIds : [eventId],
      content_type: 'product',
      num_items: numItems,
    },
    { eventID: args.orderId },
  );
}
