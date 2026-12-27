// create-stripe-payment/currencyGuard.ts
//
// Server-side currency and amount checks for create-stripe-payment.
// Pure helpers (no I/O) so they can be unit-tested with `deno test`.
//
// Vocabulary:
// - "display" = the event currency the buyer sees and pays in (payments.currency / display_currency).
// - "charge"  = the currency Stripe charges (payments.charge_currency).
// - XOF events: unchanged flow. Simple mode converts XOF -> USD on the server (566 + 1.5 %).
//   Advanced mode (web) sends the XOF display amount and the USD charge from the FX quote.
// - Non-XOF events (USD, ...): charged natively in the event currency through simple mode,
//   amount in minor units (cents) with amount_is_minor: true (web PR #94, mobile PR #65).

export const XOF_FX_BASE = 566;
export const XOF_FX_MARGIN = 1.015;

const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);
const XOF_LABELS = new Set(["XOF", "FCFA", "XOF FCFA", "CFA", "F CFA"]);

/** Upper-case ISO code. Missing/empty -> "XOF" (same default as events.currency). */
export function normalizeCurrency(value: unknown): string {
  const code = String(value ?? "").trim().toUpperCase();
  if (!code) return "XOF";
  return XOF_LABELS.has(code) ? "XOF" : code;
}

export function isZeroDecimal(currency: string): boolean {
  return ZERO_DECIMAL.has(normalizeCurrency(currency));
}

/** Major units -> Stripe minor units (XOF: unchanged, USD: cents). */
export function toMinorUnits(major: number, currency: string): number {
  const n = Number(major) || 0;
  if (isZeroDecimal(currency)) return Math.round(n);
  return Math.round((n + Number.EPSILON) * 100);
}

/** Stripe minor units -> major units, for payments.amount (numeric(10,2), major units). */
export function toMajorUnits(minor: number, currency: string): number {
  const n = Number(minor) || 0;
  if (isZeroDecimal(currency)) return Math.round(n);
  return Math.round(n) / 100;
}

/** Same USD cents the live function charges for an XOF display amount (simple mode). */
export function xofToUsdCents(xofAmount: number): number {
  const effective = Math.round(XOF_FX_BASE * XOF_FX_MARGIN); // 574
  return Math.max(1, Math.round((Math.round(xofAmount) * 100) / effective));
}

export interface GuardInput {
  /** events.currency of the event being paid (authoritative). */
  eventCurrency: unknown;
  mode: "simple" | "advanced";
  /** Simple mode: currency sent by the client (default 'XOF' as in the function). */
  requestedCurrency?: unknown;
  /** Advanced mode currencies sent by the client. */
  displayCurrency?: unknown;
  chargeCurrency?: unknown;
  /** Amounts the function computed (finalDisplayAmount / finalChargeAmount), in minor units of their currency. */
  displayAmountMinor: number;
  chargeAmountMinor: number;
  /** Authoritative order amount due, in major units of the event currency (tickets + buyer fees + add-ons - held credits). null when unknown. */
  expectedMajor: number | null;
  /** Other plausible authoritative totals (major units), e.g. orders.total when it differs by rounding. */
  alternateExpectedMajor?: number[];
  /** Order found and belonging to this event. */
  orderFound: boolean;
}

export type GuardResult =
  | { ok: true }
  | { ok: false; status: 400; code: "CURRENCY_MISMATCH" | "AMOUNT_MISMATCH" | "ORDER_REQUIRED"; error: string };

const reject = (code: "CURRENCY_MISMATCH" | "AMOUNT_MISMATCH" | "ORDER_REQUIRED", error: string): GuardResult => ({
  ok: false,
  status: 400,
  code,
  error,
});

export function checkStripePaymentCurrency(input: GuardInput): GuardResult {
  const eventCurrency = normalizeCurrency(input.eventCurrency);
  const display = Math.round(Number(input.displayAmountMinor));
  const charge = Math.round(Number(input.chargeAmountMinor));

  if (eventCurrency === "XOF") {
    // Keep the live XOF card flow exactly as it is; only refuse spoofed currencies
    // and obviously tampered (too low) amounts.
    if (input.mode === "simple") {
      const requested = normalizeCurrency(input.requestedCurrency);
      if (requested !== "XOF") {
        return reject("CURRENCY_MISMATCH", "La devise du paiement ne correspond pas à celle de l'événement.");
      }
    } else {
      const disp = normalizeCurrency(input.displayCurrency);
      const chg = normalizeCurrency(input.chargeCurrency ?? "USD");
      if (disp !== "XOF" || chg !== "USD") {
        return reject("CURRENCY_MISMATCH", "La devise du paiement ne correspond pas à celle de l'événement.");
      }
      // The USD charge must match the XOF amount at the live rate (574), within 1 cent / 1 %.
      if (Number.isFinite(display) && display > 0) {
        const expectedCharge = xofToUsdCents(display);
        const slack = Math.max(1, Math.ceil(expectedCharge * 0.01));
        if (!Number.isFinite(charge) || charge < expectedCharge - slack) {
          return reject("AMOUNT_MISMATCH", "Le montant du paiement ne correspond pas à la commande.");
        }
      }
    }
    // Underpayment guard: the XOF amount must cover the order (5 F CFA tolerance, as reserve_order_credits).
    if (input.orderFound && input.expectedMajor !== null && Number.isFinite(display)) {
      const candidates = [input.expectedMajor, ...(input.alternateExpectedMajor ?? [])]
        .filter((v) => Number.isFinite(v))
        .map((v) => Math.round(v));
      const floor = Math.min(...candidates);
      if (candidates.length > 0 && display < floor - 5) {
        return reject("AMOUNT_MISMATCH", "Le montant du paiement ne correspond pas à la commande.");
      }
    }
    return { ok: true };
  }

  // Native non-XOF event (USD, ...): the order must exist so the server knows the real total.
  if (!input.orderFound || input.expectedMajor === null) {
    return reject("ORDER_REQUIRED", "Commande introuvable pour ce paiement.");
  }
  if (input.mode !== "simple") {
    return reject("CURRENCY_MISMATCH", "La devise du paiement ne correspond pas à celle de l'événement.");
  }
  const requested = normalizeCurrency(input.requestedCurrency);
  if (requested !== eventCurrency) {
    return reject("CURRENCY_MISMATCH", "La devise du paiement ne correspond pas à celle de l'événement.");
  }
  const expected = toMinorUnits(input.expectedMajor, eventCurrency);
  const alternates = (input.alternateExpectedMajor ?? []).map((v) => toMinorUnits(v, eventCurrency));
  const accepted = [expected, ...alternates];
  // Native charge: display and charge are the same currency and amount.
  if (!accepted.includes(display) || charge !== display) {
    return reject("AMOUNT_MISMATCH", "Le montant du paiement ne correspond pas à la commande.");
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Authoritative ticket total, in major units, keeping cents.
// Mirrors public.calculate_order_total() / effective_ticket_price(), except the
// database rounds every unit price to a whole number (fine for XOF, not for USD cents).
// ---------------------------------------------------------------------------

export interface PriceTier {
  price: number;
  starts_at?: string | null;
  ends_at?: string | null;
  status?: string | null;
  created_at?: string | null;
  id?: string | null;
}

export interface TicketPricing {
  basePrice: number;
  /** event_date_id -> override price */
  dateOverrides: Map<string, number>;
  tiers: PriceTier[];
}

export function effectiveUnitPrice(
  pricing: TicketPricing,
  eventDateId: string | null,
  now: Date = new Date(),
  keepCents = true,
): number {
  const round = (v: number) => (keepCents ? Math.round((Number(v) + Number.EPSILON) * 100) / 100 : Math.round(Number(v)));
  if (eventDateId) {
    const ov = pricing.dateOverrides.get(eventDateId.toLowerCase());
    if (ov !== undefined) return round(ov);
  }
  const baseRounded = Math.round(pricing.basePrice);
  const t = now.getTime();
  const active = pricing.tiers
    .filter((tier) => {
      if (tier.status !== "ACTIVE") return false;
      if (tier.starts_at && new Date(tier.starts_at).getTime() > t) return false;
      if (!tier.ends_at || new Date(tier.ends_at).getTime() <= t) return false;
      const p = Math.round(Number(tier.price));
      return p < baseRounded && (baseRounded - p) * 100 >= baseRounded;
    })
    .sort((a, b) =>
      Math.round(Number(a.price)) - Math.round(Number(b.price)) ||
      String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) ||
      String(a.id ?? "").localeCompare(String(b.id ?? ""))
    );
  if (active.length > 0) return round(Number(active[0].price));
  return round(pricing.basePrice);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function computeOrderTicketTotal(
  order: {
    ticket_quantities?: Record<string, unknown> | null;
    event_date_id?: string | null;
    line_allocations?: Array<{ ticket_type_id?: string; event_date_id?: string | null; quantity?: unknown }> | null;
  },
  pricingByTicketType: Map<string, TicketPricing>,
  now: Date = new Date(),
  keepCents = true,
): number {
  let total = 0;
  const quantities = order.ticket_quantities ?? {};
  const lines = Array.isArray(order.line_allocations) ? order.line_allocations : [];
  const useLines = lines.length > 0;
  for (const [rawId, rawQty] of Object.entries(quantities)) {
    const id = rawId.toLowerCase();
    const pricing = pricingByTicketType.get(id);
    if (!pricing) continue;
    const quantity = Number(rawQty);
    if (!Number.isFinite(quantity)) continue;
    let lineSum: number | null = null;
    const valid = (x: { event_date_id?: string | null; quantity?: unknown }) =>
      UUID_RE.test(String(x.event_date_id ?? "")) && /^[0-9]{1,4}$/.test(String(x.quantity ?? ""));
    if (useLines) {
      const mine = lines.filter((x) => String(x.ticket_type_id ?? "").toLowerCase() === id && valid(x));
      if (mine.length > 0) lineSum = mine.reduce((s, x) => s + Number(x.quantity), 0);
      if (lineSum !== null && lineSum === Math.trunc(quantity)) {
        for (const x of mine) {
          total += effectiveUnitPrice(pricing, String(x.event_date_id), now, keepCents) * Number(x.quantity);
        }
        continue;
      }
    }
    const dateId = order.event_date_id ?? null;
    total += effectiveUnitPrice(pricing, dateId, now, keepCents) * Math.trunc(quantity);
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}
