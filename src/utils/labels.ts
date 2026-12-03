import { formatCurrency } from './formatters';
import type { PromoView } from './effectivePrice';

/** Known English category names stored in the database, shown in French. */
const CATEGORY_FR: Record<string, string> = {
  cinema: 'Cinéma',
  'music concerts': 'Concerts',
  'music concert': 'Concerts',
  concerts: 'Concerts',
  'concerts de musique': 'Concerts',
  sports: 'Sport',
  sport: 'Sport',
  festivals: 'Festivals',
  festival: 'Festivals',
  theatre: 'Théâtre',
  theater: 'Théâtre',
  nightlife: 'Soirées',
  conference: 'Conférences',
  conferences: 'Conférences',
  comedy: 'Humour',
  family: 'Famille',
  attractions: 'Attractions',
};

export function categoryLabelFr(name?: string | null): string {
  if (!name) return '';
  const key = name.trim().toLowerCase();
  return CATEGORY_FR[key] ?? name;
}

/** Known English ticket names shown on public cards. */
const TICKET_NAME_FR: Record<string, string> = {
  'general admission': 'Entrée simple',
  'general admission ticket': 'Billet entrée générale',
  'standard admission ticket': 'Billet d’entrée',
  'standard admission': 'Entrée',
  'vip admission ticket': 'Entrée VIP',
  adult: 'Adulte',
  child: 'Enfant',
  'family pack': 'Pack famille',
  free: 'Invitation',
  'free entry': 'Invitation',
};

/** Display label only. Does not change the value stored on the order. */
export function paymentMethodLabel(raw?: string | null): string {
  const value = (raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!value) return '';
  if (value.includes('orange')) return 'Orange Money';
  if (value.includes('moov')) return 'Moov Money';
  if (value.includes('card') || value.includes('carte') || value.includes('stripe') || value.includes('visa') || value.includes('master')) return 'Carte';
  if (value.includes('mobile')) return 'Mobile Money';
  return raw!.trim();
}

export function ticketNameFr(name?: string | null): string {
  if (!name) return '';
  const mapped = TICKET_NAME_FR[name.trim().toLowerCase()];
  return mapped ?? name;
}

export interface SellableTicket {
  price?: number | null;
  /** Set by withEffectivePrices() when the server reports a live promo on this type. */
  promo?: PromoView | null;
  available?: number | null;
  sales_enabled?: boolean | null;
  is_paused?: boolean | null;
  on_sale?: boolean | null;
  is_active?: boolean | null;
  status?: string | null;
}

export function isTicketSellable(ticket: SellableTicket): boolean {
  if (ticket.sales_enabled === false) return false;
  if (ticket.is_paused === true) return false;
  if (ticket.on_sale === false) return false;
  if (ticket.is_active === false) return false;
  const status = (ticket.status ?? '').toUpperCase();
  if (status === 'PAUSED' || status === 'SOLD_OUT' || status === 'DISABLED') return false;
  if (typeof ticket.available === 'number' && ticket.available <= 0) return false;
  return true;
}

export type PriceTone = 'free' | 'paid' | 'soon' | 'soldout' | 'unpriced';

/**
 * A price of 0, or tickets that are not on sale, is not a free event.
 * Flip this only when `events.is_free` exists. See docs/redesign/db-expansion.md.
 */
export const SHOW_FREE_FROM_ZERO_PRICE = false;

export function eventPricePresentation(event: {
  price?: number | null;
  currency?: string | null;
  is_free?: boolean | null;
  ticket_types?: SellableTicket[] | null;
}): { tone: PriceTone; label: string; promo?: PromoView } {
  const currency = event.currency ?? 'XOF';
  // Never say « Gratuit ». is_free is not a database column; treat it like an unpriced listing.
  if (event.is_free === true) {
    return { tone: 'unpriced', label: 'Prix bientôt disponible' };
  }

  const types = event.ticket_types;
  const opened = (types ?? []).filter(
    (ticket) => ticket.sales_enabled === true && Number(ticket.price) > 0,
  );
  if (opened.length > 0) {
    const prices = opened.map((ticket) => Number(ticket.price));
    const min = Math.min(...prices);
    const distinct = new Set(prices);
    const amount = formatCurrency(min, currency);
    // The promo shown is the one on the cheapest open ticket (what "Dès" refers to).
    const promo = opened.find((ticket) => Number(ticket.price) === min && ticket.promo)?.promo ?? undefined;
    return {
      tone: 'paid',
      label: distinct.size > 1 ? `Dès ${amount}` : amount,
      ...(promo ? { promo } : {}),
    };
  }

  // Tariffs are loaded and none are on sale: a zero or a stale price is not "Gratuit".
  if (types && types.length > 0) {
    const announced = types.map((ticket) => Number(ticket.price)).filter((price) => price > 0);
    if (announced.length > 0) {
      return {
        tone: 'soon',
        label: `Dès ${formatCurrency(Math.min(...announced), currency)} · vente pas encore ouverte`,
      };
    }
    return { tone: 'unpriced', label: 'Prix bientôt disponible' };
  }

  const fallback = Number(event.price ?? NaN);
  if (SHOW_FREE_FROM_ZERO_PRICE && (!Number.isFinite(fallback) || fallback <= 0)) {
    return { tone: 'unpriced', label: 'Prix bientôt disponible' };
  }
  if (Number.isFinite(fallback) && fallback > 0) {
    return { tone: 'paid', label: formatCurrency(fallback, currency) };
  }
  return { tone: 'unpriced', label: 'Prix bientôt disponible' };
}

export type TicketVisualState =
  | 'valid'
  | 'scanned'
  | 'transferred'
  | 'cancelled'
  | 'postponed'
  | 'offline';

export function ticketStateFromRecord(ticket: {
  status?: string | null;
  scanned_at?: string | null;
}): TicketVisualState {
  const status = (ticket.status ?? '').toUpperCase();
  if (ticket.scanned_at || status === 'SCANNED' || status === 'USED') return 'scanned';
  if (status === 'TRANSFERRED') return 'transferred';
  if (status === 'CANCELLED' || status === 'REFUNDED' || status === 'VOID') return 'cancelled';
  if (status === 'POSTPONED') return 'postponed';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  return 'valid';
}

/** Visual tier from the ticket name and price. No extra DB column. */
export type TicketTier = 'pass' | 'vip' | 'guest' | 'free' | 'multi';

export function inferTicketTier(name?: string | null, price?: number | null): TicketTier {
  const n = (name ?? '').toLowerCase();
  if (/invit[eé]|honneur|guest of honour|guest of honor/.test(n)) return 'guest';
  if (/multi|jours|jour\b|pass\s*\d/.test(n) && /jour|day|pass/.test(n)) return 'multi';
  if (/\bvip\b/.test(n)) return 'vip';
  if (price === 0 || /gratuit|free/.test(n)) return 'free';
  return 'pass';
}

export function tierLabel(tier: TicketTier, name?: string | null): string {
  if (tier === 'vip') return 'VIP';
  if (tier === 'guest') return 'Invité d’honneur';
  if (tier === 'free') return 'Invitation';
  if (tier === 'multi') return ticketNameFr(name) || 'Pass multi-jours';
  return 'Pass';
}
