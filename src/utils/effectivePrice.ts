/**
 * Effective ticket price, as decided by the server (Phase 2).
 *
 * The database function effective_ticket_price() is the only place that decides
 * what a ticket costs at a given time (regular price, presale tier, séance
 * override). The apps never compute a discount: they read it, and show it only
 * when the server says a promo is active. Before the migration (or if the RPC
 * fails) every function here falls back to the regular ticket_types.price.
 */

import { roundPricePreservingCents } from './currencyAmount';

export const PRICE_TIME_ZONE = 'Africa/Ouagadougou';

export interface EffectivePrice {
  ticket_type_id: string;
  /** What the buyer pays per ticket (whole XOF). */
  price: number;
  /** Regular price. Only set when a promo is active. */
  original_price: number | null;
  discount_percent: number | null;
  tier_label: string | null;
  /** Promo end, ISO instant (UTC). Only set when a promo is active. */
  ends_at: string | null;
  is_promo: boolean;
}

/** What the UI shows for a live promo. */
export interface PromoView {
  original: number;
  percent: number;
  /** "-30 %" with a no-break space. */
  badge: string;
  tierLabel: string;
  endsAt: string | null;
  /** "jusqu'au 20 déc." or null. */
  endsLabel: string | null;
}

type Raw = Record<string, unknown>;

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Validate one server row. A promo is accepted only if it is coherent
 * (original strictly above price, price not negative). Anything else is
 * treated as "no promo", so a bad row can never show a fake discount.
 */
export function normalizeEffectivePrice(raw: unknown): EffectivePrice | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Raw;
  const id = typeof row.ticket_type_id === 'string' ? row.ticket_type_id : '';
  const price = num(row.price);
  if (!id || price === null || price < 0) return null;

  const original = num(row.original_price);
  const percent = num(row.discount_percent);
  const promo =
    row.is_promo === true && original !== null && original > price && percent !== null && percent >= 1 && percent <= 99;

  return {
    ticket_type_id: id,
    price: roundPricePreservingCents(price),
    original_price: promo ? roundPricePreservingCents(original as number) : null,
    discount_percent: promo ? Math.floor(percent as number) : null,
    tier_label: promo ? (typeof row.tier_label === 'string' && row.tier_label.trim() ? row.tier_label.trim() : 'Prévente') : null,
    ends_at: promo && typeof row.ends_at === 'string' ? row.ends_at : null,
    is_promo: promo,
  };
}

export function normalizeEffectivePrices(rows: unknown): Map<string, EffectivePrice> {
  const out = new Map<string, EffectivePrice>();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const parsed = normalizeEffectivePrice(row);
    if (parsed) out.set(parsed.ticket_type_id, parsed);
  }
  return out;
}

/** "jusqu'au 20 déc." : the last day the price is available, in Ouagadougou time. */
export function promoEndsLabel(endsAt: string | null | undefined, timeZone: string = PRICE_TIME_ZONE): string | null {
  if (!endsAt) return null;
  const end = new Date(endsAt);
  if (Number.isNaN(end.getTime())) return null;
  // ends_at is exclusive: show the last day on which the price still applies.
  const lastMoment = new Date(end.getTime() - 60_000);
  const text = new Intl.DateTimeFormat('fr-FR', { timeZone, day: 'numeric', month: 'short' }).format(lastMoment);
  return `jusqu’au ${text}`;
}

export function promoBadge(percent: number): string {
  return `-${Math.floor(percent)}\u00a0%`;
}

export function promoView(price: EffectivePrice | null | undefined): PromoView | null {
  if (!price || !price.is_promo || price.original_price === null || price.discount_percent === null) return null;
  return {
    original: price.original_price,
    percent: price.discount_percent,
    badge: promoBadge(price.discount_percent),
    tierLabel: price.tier_label || 'Prévente',
    endsAt: price.ends_at,
    endsLabel: promoEndsLabel(price.ends_at),
  };
}

/** Price to charge and show for one ticket type: server price when known, else the regular price. */
export function priceFor(ticketTypeId: string, regularPrice: number, map?: Map<string, EffectivePrice> | null): number {
  const hit = map?.get(ticketTypeId);
  return hit ? hit.price : Number(regularPrice) || 0;
}

/**
 * Overlay live promos on loaded ticket types. Only types with an active promo
 * change: `price` becomes the effective price, `regular_price` keeps the old
 * one and `promo` carries what the UI shows. Without promos the input is returned as is.
 */
export function withEffectivePrices<T extends { id: string; price: number }>(
  tickets: T[] | null | undefined,
  map: Map<string, EffectivePrice> | null | undefined,
): Array<T & { regular_price?: number; promo?: PromoView | null }> {
  const list = (tickets ?? []) as Array<T & { regular_price?: number; promo?: PromoView | null }>;
  if (!map || map.size === 0) return list;
  return list.map((ticket) => {
    const hit = map.get(ticket.id);
    if (!hit) return ticket;
    const promo = promoView(hit);
    if (promo) {
      // Idempotent: an already overlaid ticket keeps its real regular price.
      return { ...ticket, regular_price: Number(ticket.regular_price ?? ticket.price), price: hit.price, promo };
    }
    if (ticket.promo) {
      // The promo ended since the list was loaded: back to the server's current price.
      const rest: Record<string, unknown> = { ...ticket, price: hit.price };
      delete rest.promo;
      delete rest.regular_price;
      return rest as unknown as T & { regular_price?: number; promo?: PromoView | null };
    }
    return ticket;
  });
}

export function withEffectivePricesOnEvents<E extends { ticket_types?: Array<{ id: string; price: number }> | null }>(
  events: E[],
  map: Map<string, EffectivePrice> | null | undefined,
): E[] {
  if (!map || map.size === 0) return events;
  return events.map((event) =>
    event.ticket_types && event.ticket_types.length
      ? ({ ...event, ticket_types: withEffectivePrices(event.ticket_types, map) } as E)
      : event,
  );
}
