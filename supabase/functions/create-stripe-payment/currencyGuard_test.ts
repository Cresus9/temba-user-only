// deno test supabase/functions/create-stripe-payment/currencyGuard_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import {
  checkStripePaymentCurrency,
  computeOrderTicketTotal,
  toMajorUnits,
  xofToUsdCents,
  type TicketPricing,
} from "./currencyGuard.ts";

const usdOrder = {
  eventCurrency: "USD",
  mode: "simple" as const,
  orderFound: true,
  expectedMajor: 25,
};

Deno.test("valid USD order: $25.00 sent as 2500 cents, currency USD -> accepted", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    requestedCurrency: "USD",
    displayAmountMinor: 2500,
    chargeAmountMinor: 2500,
  });
  assertEquals(r.ok, true);
});

Deno.test("valid USD order with cents: $19.99 -> 1999 accepted even if orders.total was rounded to 20", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    expectedMajor: 19.99,
    alternateExpectedMajor: [20],
    requestedCurrency: "usd",
    displayAmountMinor: 1999,
    chargeAmountMinor: 1999,
  });
  assertEquals(r.ok, true);
});

Deno.test("tampered currency: USD requested for an XOF event (simple mode) -> 400 CURRENCY_MISMATCH", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "simple",
    requestedCurrency: "USD",
    displayAmountMinor: 100,
    chargeAmountMinor: 100,
    expectedMajor: 5000,
    orderFound: true,
  });
  assertEquals(r.ok, false);
  if (!r.ok) {
    assertEquals(r.status, 400);
    assertEquals(r.code, "CURRENCY_MISMATCH");
  }
});

Deno.test("tampered currency: XOF requested for a USD event -> 400 CURRENCY_MISMATCH", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    requestedCurrency: "XOF",
    displayAmountMinor: 2500,
    chargeAmountMinor: 435,
  });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.code, "CURRENCY_MISMATCH");
});

Deno.test("tampered currency: advanced mode (XOF display / USD charge) on a USD event -> 400", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    mode: "advanced",
    displayCurrency: "XOF",
    chargeCurrency: "USD",
    displayAmountMinor: 2500,
    chargeAmountMinor: 1,
  });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.code, "CURRENCY_MISMATCH");
});

Deno.test("tampered USD amount: 100 cents for a $25.00 order -> 400 AMOUNT_MISMATCH", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    requestedCurrency: "USD",
    displayAmountMinor: 100,
    chargeAmountMinor: 100,
  });
  assertEquals(r.ok, false);
  if (!r.ok) {
    assertEquals(r.status, 400);
    assertEquals(r.code, "AMOUNT_MISMATCH");
  }
});

Deno.test("USD order without an order row -> 400 ORDER_REQUIRED", () => {
  const r = checkStripePaymentCurrency({
    ...usdOrder,
    orderFound: false,
    expectedMajor: null,
    requestedCurrency: "USD",
    displayAmountMinor: 2500,
    chargeAmountMinor: 2500,
  });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.code, "ORDER_REQUIRED");
});

Deno.test("existing XOF simple mode (mobile): 1000 F CFA, currency XOF -> accepted", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "simple",
    requestedCurrency: "XOF",
    displayAmountMinor: 1000,
    chargeAmountMinor: xofToUsdCents(1000),
    expectedMajor: 1000,
    orderFound: true,
  });
  assertEquals(r.ok, true);
});

Deno.test("existing XOF advanced mode (web FX quote): 1000 F CFA -> 174 USD cents -> accepted", () => {
  assertEquals(xofToUsdCents(1000), 174);
  const r = checkStripePaymentCurrency({
    eventCurrency: null, // events.currency null defaults to XOF
    mode: "advanced",
    displayCurrency: "XOF",
    chargeCurrency: "USD",
    displayAmountMinor: 1000,
    chargeAmountMinor: 174,
    expectedMajor: 1000,
    orderFound: true,
  });
  assertEquals(r.ok, true);
});

Deno.test("XOF advanced mode with USD charge tampered to 1 cent -> 400 AMOUNT_MISMATCH", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "advanced",
    displayCurrency: "XOF",
    chargeCurrency: "USD",
    displayAmountMinor: 5000,
    chargeAmountMinor: 1,
    expectedMajor: 5000,
    orderFound: true,
  });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.code, "AMOUNT_MISMATCH");
});

Deno.test("XOF amount far below the order (100 for a 5000 order) -> 400 AMOUNT_MISMATCH", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "simple",
    requestedCurrency: "XOF",
    displayAmountMinor: 100,
    chargeAmountMinor: xofToUsdCents(100),
    expectedMajor: 5000,
    orderFound: true,
  });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.code, "AMOUNT_MISMATCH");
});

Deno.test("XOF with wallet credits: pays 800 of a 1000 order after 200 credits held -> accepted", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "simple",
    requestedCurrency: "XOF",
    displayAmountMinor: 800,
    chargeAmountMinor: xofToUsdCents(800),
    expectedMajor: 800,
    orderFound: true,
  });
  assertEquals(r.ok, true);
});

Deno.test("XOF without order (legacy call) keeps working", () => {
  const r = checkStripePaymentCurrency({
    eventCurrency: "XOF",
    mode: "simple",
    requestedCurrency: "XOF",
    displayAmountMinor: 1000,
    chargeAmountMinor: 174,
    expectedMajor: null,
    orderFound: false,
  });
  assertEquals(r.ok, true);
});

Deno.test("payments.amount units: USD cents -> dollars, XOF unchanged", () => {
  assertEquals(toMajorUnits(1999, "USD"), 19.99);
  assertEquals(toMajorUnits(2500, "USD"), 25);
  assertEquals(toMajorUnits(1000, "XOF"), 1000);
});

Deno.test("order ticket total keeps USD cents and applies presale tiers / date prices", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const d = "33333333-3333-4333-8333-333333333333";
  const pricing = new Map<string, TicketPricing>([
    [a, { basePrice: 19.99, dateOverrides: new Map(), tiers: [] }],
    [b, {
      basePrice: 30,
      dateOverrides: new Map([[d, 12.5]]),
      tiers: [{ price: 25, status: "ACTIVE", ends_at: "2099-01-01T00:00:00Z" }],
    }],
  ]);
  assertEquals(computeOrderTicketTotal({ ticket_quantities: { [a]: 2 } }, pricing), 39.98);
  assertEquals(computeOrderTicketTotal({ ticket_quantities: { [b]: 1 } }, pricing), 25);
  assertEquals(computeOrderTicketTotal({ ticket_quantities: { [b]: 1 }, event_date_id: d }, pricing), 12.5);
  // XOF mode rounds like the database
  assertEquals(computeOrderTicketTotal({ ticket_quantities: { [a]: 2 } }, pricing, new Date(), false), 40);
});
