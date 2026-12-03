/**
 * NEEDS APPLY — DO NOT MERGE OR DEPLOY before the Phase 2 migration is applied.
 *
 * Decides what to charge once the order exists and the database has stamped the
 * effective price on its tickets (get_order_price_quote). Pure: no I/O, so it is
 * unit-tested. See PHASE-2-SPEC.md, section "Payment edge functions".
 *
 * Vocabulary (all whole XOF):
 *   S  server price: sum of what the tickets cost now (presale included)
 *   R  regular price: sum of the regular prices
 *   D  R - S, the promo discount (0 when no promo)
 *   A  amount the client sent (tickets + add-ons)
 */
export const PRICE_TOLERANCE_XOF = 5;

export interface PriceQuote {
  /** Σ unit_price_paid of the order's tickets. */
  total: number;
  /** Σ list_price (regular). */
  regular_total: number;
  /** Tickets with a stamped price. 0 before the migration or for unstamped orders. */
  stamped: number;
  tickets: number;
}

export type PriceMode = 'effective' | undefined;

export type ReconcileResult =
  | { ok: true; charge: number; adjusted: boolean; reason: 'no_quote' | 'no_promo' | 'strict' | 'legacy_adjusted' | 'as_sent' }
  | { ok: false; code: 'PRICE_CHANGED'; expected_min: number };

/** null when the RPC is missing, failed, or the order has no stamped tickets (fallback = today's behavior). */
export function parseQuote(raw: unknown): PriceQuote | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Record<string, unknown>;
  const n = (v: unknown) => (v === null || v === undefined ? NaN : Number(v));
  const total = n(q.total);
  const regular = n(q.regular_total);
  const stamped = n(q.stamped);
  const tickets = n(q.tickets);
  if (![total, regular, stamped, tickets].every(Number.isFinite)) return null;
  if (tickets <= 0 || stamped !== tickets) return null;
  return { total: Math.round(total), regular_total: Math.round(regular), stamped, tickets };
}

export function reconcileCharge(input: {
  clientAmount: number;
  mode: PriceMode;
  quote: PriceQuote | null;
  /** Wallet credits the server will deduct for this order (F CFA). The client amount is net of them. */
  credits?: number;
  tolerance?: number;
}): ReconcileResult {
  const tol = input.tolerance ?? PRICE_TOLERANCE_XOF;
  const A = Math.round(input.clientAmount);
  const credits = Math.max(0, Math.round(Number(input.credits) || 0));
  const q = input.quote;
  if (!q) return { ok: true, charge: A, adjusted: false, reason: 'no_quote' };

  const S = q.total;
  const R = q.regular_total;
  const D = R - S;

  // No promo on this order: exactly today's behaviour (no new rejection).
  if (D <= 0) return { ok: true, charge: A, adjusted: false, reason: 'no_promo' };

  // What the client believes the tickets (+ add-ons) cost before credits.
  const belief = A + credits;

  if (input.mode === 'effective') {
    // The client knows about promos: its amount must already include the server price.
    if (belief < S - tol) return { ok: false, code: 'PRICE_CHANGED', expected_min: S };
    return { ok: true, charge: A, adjusted: false, reason: 'strict' };
  }

  // Legacy client (no price_mode): it only knows the regular price.
  if (belief >= R - tol) {
    const charge = A - D;
    if (charge < 1) return { ok: false, code: 'PRICE_CHANGED', expected_min: S };
    // Charge the promo price: never more than the buyer was shown as final.
    return { ok: true, charge, adjusted: true, reason: 'legacy_adjusted' };
  }
  if (belief >= S - tol) return { ok: true, charge: A, adjusted: false, reason: 'as_sent' };
  return { ok: false, code: 'PRICE_CHANGED', expected_min: S };
}
