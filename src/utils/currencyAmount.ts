/**
 * Currency-aware money rounding and payment-method rules.
 *
 * Zero-decimal currencies (XOF, XAF, ...) are whole units, exactly as before.
 * Two-decimal currencies (USD, EUR, ...) keep their cents.
 */

/** ISO 4217 currencies with no minor unit (Stripe zero-decimal list, plus CFA francs). */
const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF',
  'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

/** Labels historically used for the CFA franc on Temba. */
const XOF_LABELS = new Set(['XOF', 'FCFA', 'XOF FCFA', 'CFA', 'F CFA']);

/**
 * Upper-case currency code. A missing currency stays '' here: callers decide.
 * Checkout treats a missing currency as XOF for payment methods (same default as before),
 * but keeps the previous FX-quote rule, which only ran for an explicit 'XOF'.
 */
export function normalizeCurrencyCode(currency?: string | null): string {
  const code = String(currency ?? '').trim().toUpperCase();
  if (!code) return '';
  return XOF_LABELS.has(code) ? 'XOF' : code;
}

export function isZeroDecimalCurrency(currency?: string | null): boolean {
  const code = normalizeCurrencyCode(currency) || 'XOF';
  return ZERO_DECIMAL_CURRENCIES.has(code);
}

/**
 * Round a money amount for its currency:
 * - zero-decimal (XOF, XAF, ...): whole units, same as Math.round(x)
 * - two-decimal (USD, EUR, GHS, NGN, ...): 2 decimal places
 */
export function roundMoneyForCurrency(amount: number, currency?: string | null): number {
  const n = Number(amount) || 0;
  if (isZeroDecimalCurrency(currency)) return Math.round(n);
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Price normalization where the currency is not known (shared price maps).
 * Whole amounts (every XOF price) stay whole, exactly as Math.round did.
 * An amount that already carries cents (e.g. USD 19.99) keeps them instead of
 * being rounded to a whole unit. Currency-aware rounding happens later, where
 * the event currency is known (checkout).
 */
export function roundPricePreservingCents(price: number): number {
  const n = Number(price) || 0;
  if (Number.isInteger(n)) return n;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Amount + flags to send to create-stripe-payment (simple mode).
 *
 * The live function computes rawAmount = amount_is_minor ? amount : Math.round(amount * 100).
 * - XOF: unchanged. Whole FCFA with amount_is_minor: true (the server treats XOF as whole units).
 * - Other currencies: minor units (cents) with amount_is_minor: true, so $19.99 -> 1999.
 */
export function stripeSimpleModeAmount(
  amount: number,
  currency?: string | null,
): { amount: number; currency: string; amount_is_minor: true } {
  const code = normalizeCurrencyCode(currency) || 'XOF';
  if (code === 'XOF') {
    return { amount: Math.round(Number(amount) || 0), currency: 'XOF', amount_is_minor: true };
  }
  const major = roundMoneyForCurrency(Number(amount) || 0, code);
  const minor = isZeroDecimalCurrency(code) ? Math.round(major) : Math.round((major + Number.EPSILON) * 100);
  return { amount: minor, currency: code, amount_is_minor: true };
}

/**
 * Mobile Money (Orange / Moov via pawaPay, XOF only) is offered for XOF events only.
 * USD and other non-XOF events are card only.
 */
export function mobileMoneyAvailableForCurrency(currency?: string | null): boolean {
  return (normalizeCurrencyCode(currency) || 'XOF') === 'XOF';
}

/** True only for an explicit XOF currency (the previous FX-quote condition was currency === 'XOF'). */
export function isExplicitXof(currency?: string | null): boolean {
  return currency === 'XOF';
}
