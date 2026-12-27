/**
 * Cheapest live price per event, from the public `event_from_prices` view (same source as the mobile app).
 * The view already calls effective_ticket_price(), so promo windows are decided by the server.
 * The web listing feed (get-events) does not include ticket_types, so cards cannot see promos
 * through ticket_types alone; this row gives every card the live "from" price and its promo.
 * Pure helpers, no network (tested with vitest).
 */
import { formatCurrency } from './formatters';
import { roundPricePreservingCents } from './currencyAmount';
import { promoBadge, promoEndsLabel, type PromoView } from './effectivePrice';

export interface EventFromPrice {
  event_id: string;
  from_price: number;
  from_original_price: number | null;
  from_discount_percent: number | null;
  from_tier_label: string | null;
  promo_ends_at: string | null;
  has_promo: boolean;
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Accept a view row only when the from-price is a real amount. Promo fields require a coherent discount. */
export function normalizeEventFromPrice(raw: unknown): EventFromPrice | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.event_id === 'string' ? row.event_id : '';
  const price = num(row.from_price);
  if (!id || price === null || price <= 0) return null;
  const original = num(row.from_original_price);
  const percent = num(row.from_discount_percent);
  const promo =
    row.has_promo === true &&
    original !== null &&
    original > price &&
    percent !== null &&
    percent >= 1 &&
    percent <= 99;
  const label = typeof row.from_tier_label === 'string' && row.from_tier_label.trim()
    ? row.from_tier_label.trim()
    : 'Prévente';
  return {
    event_id: id,
    from_price: roundPricePreservingCents(price),
    from_original_price: promo ? roundPricePreservingCents(original as number) : null,
    from_discount_percent: promo ? Math.floor(percent as number) : null,
    from_tier_label: promo ? label : null,
    promo_ends_at: promo && typeof row.promo_ends_at === 'string' ? row.promo_ends_at : null,
    has_promo: promo,
  };
}

export function eventFromPriceMap(rows: unknown): Map<string, EventFromPrice> {
  const out = new Map<string, EventFromPrice>();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const parsed = normalizeEventFromPrice(row);
    if (parsed) out.set(parsed.event_id, parsed);
  }
  return out;
}

/** Promo shown on a card: same shape as ticket promos so PromoExtras renders it unchanged. */
export function fromPricePromoView(row: EventFromPrice | null | undefined): PromoView | null {
  if (!row || !row.has_promo || row.from_original_price === null || row.from_discount_percent === null) return null;
  return {
    original: row.from_original_price,
    percent: row.from_discount_percent,
    badge: promoBadge(row.from_discount_percent),
    tierLabel: row.from_tier_label || 'Prévente',
    endsAt: row.promo_ends_at,
    endsLabel: promoEndsLabel(row.promo_ends_at),
  };
}

export type CardPrice = { tone: string; label: string; promo?: PromoView };

const SOON_SUFFIX = /\s·\svente pas encore ouverte$/i;

/**
 * Card price with the live from-price, matching the mobile app:
 * "Dès 1 000 F CFA" + struck "3 000 F CFA" + "-66 %" while a promo is live.
 * - A promo is shown only when the base label is a real paid price (never on
 *   "Prix bientôt disponible", "Vente pas encore ouverte" or past events).
 * - Without a promo, a paid label that is a bare amount follows the live from-price
 *   when it differs, so an ended promo never leaves a stale amount.
 * - A price of 0 or missing never becomes "Gratuit".
 */
export function applyFromPriceToCard<T extends CardPrice>(
  base: T,
  row: EventFromPrice | null | undefined,
  currency?: string | null,
): T {
  if (!row || base.tone !== 'paid') return base;
  if (SOON_SUFFIX.test(base.label)) return base;
  const cur = currency || 'XOF';
  const hadFrom = /^Dès\s/.test(base.label);
  const promo = fromPricePromoView(row);

  if (promo) {
    const amount = formatCurrency(row.from_price, cur);
    return { ...base, label: hadFrom ? `Dès ${amount}` : amount, promo };
  }

  if (base.promo) {
    // Ticket data already carries a live promo: keep it.
    return base;
  }

  const amount = formatCurrency(row.from_price, cur);
  const bare = base.label.replace(/^Dès\s/, '');
  if (bare === amount) return base;
  // Only rewrite plain amounts; leave anything else (ranges, notes) alone.
  if (!/^[\d\s\u202f\u00a0.,]+(F\s?CFA|FCFA|XOF|€|\$)?$/i.test(bare.trim())) return base;
  return { ...base, label: hadFrom ? `Dès ${amount}` : amount };
}

/**
 * Mobile parity: the mobile app prints "Dès <promo price>" ("Dès 1 000 F CFA") on its cards
 * while a promo is live. Web keeps its own "Dès" rule for regular prices and adds it on promos.
 */
export function withFromPrefix<T extends CardPrice>(price: T): T {
  if (!price.promo || /^Dès\s/.test(price.label)) return price;
  return { ...price, label: `Dès ${price.label}` };
}

/** Event page hero: promo line only while tickets are on sale and the server reports a live promo. */
export function detailHeroPromo(
  event: { id?: string; currency?: string | null },
  mode: string,
  map: Map<string, EventFromPrice>,
): { label: string; promo: PromoView } | null {
  if (mode !== 'open' && mode !== 'date') return null;
  const row = event.id ? map.get(event.id) : undefined;
  const promo = fromPricePromoView(row);
  if (!row || !promo) return null;
  return { label: `Dès ${formatCurrency(row.from_price, event.currency || 'XOF')}`, promo };
}

