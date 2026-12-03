/**
 * The advertised ticket price is the price paid.
 * Buyer-facing totals never add a platform service fee.
 */
export function buyerPayableTotal(subtotal: number, addonTotal = 0): number {
  const tickets = Number(subtotal) || 0;
  const addons = Number(addonTotal) || 0;
  return Math.round(tickets + addons);
}

/** Kept on checkout state for compatibility; always 0 for buyers. */
export const BUYER_PROCESSING_FEE = 0;
