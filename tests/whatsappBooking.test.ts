// Vitest: WhatsApp in-chat booking pure logic + state machine.
import { describe, it, expect } from "vitest";
import {
  COPY,
  alreadyProcessed,
  buildOutgoingPayload,
  dateLabel,
  detectOperator,
  emptySession,
  formatFcfa,
  isEventListable,
  matchEventsByKeyword,
  normalizeBfMsisdn,
  orangeUssdCode,
  parseInboundMessages,
  parseOtp,
  parseQuantity,
  planDateSelection,
  reduceBooking,
  rememberMessageId,
  upcomingDates,
  withinListingWindow,
  type DateOption,
  type EngineDeps,
  type EventRow,
  type InboundMessage,
  type PaymentOutcome,
  type PaymentStatus,
  type Session,
  type Tier,
} from "../supabase/functions/whatsapp-webhook/bookingCore.ts";
import {
  buildPaymentBody,
  guestPlaceholderEmail,
  makeEngineDeps,
  markOrderWhatsAppBuyer,
  classifyPaymentResponse,
  handleBookingMessages,
} from "../supabase/functions/whatsapp-webhook/bookingHandler.ts";

// Fixed "now": 23 Dec 2026 22:00 Ouagadougou (UTC+0). Built from parts, never from a date string.
const NOW = Date.UTC(2026, 11, 23, 22, 0, 0);
const WA = "22670123456"; // Moov
const WA_ORANGE = "22676123456";

const bobo: EventRow = {
  id: "ev-bobo", slug: "festival-bobo-ambiance-5e-edition-e487c74f", title: "Festival Bobo Ambiance – 5e édition",
  date: "2026-12-26", time: "20:00", city: "Bobo-Dioulasso", status: "PUBLISHED",
  ticket_types: [
    { id: "tt-std", name: "Entrée Standard", price: 3000, available: 100, sales_enabled: true },
    { id: "tt-vip", name: "VIP", price: 5000, available: 50, sales_enabled: true },
  ],
};
const cine: EventRow = {
  id: "ev-cine", slug: "cine-burkina", title: "Ciné Burkina", date: "2026-12-24", time: "10:00", city: "Ouagadougou", status: "PUBLISHED",
  ticket_types: [{ id: "tt-cine", name: "Place", price: 2000, available: 500, sales_enabled: true }],
};
const old: EventRow = {
  id: "ev-old", slug: "concert-passe", title: "Concert passé Bobo", date: "2026-12-20", status: "PUBLISHED",
  ticket_types: [{ id: "tt-old", name: "Std", price: 1000, available: 10, sales_enabled: true }],
};
const closedSales: EventRow = {
  id: "ev-closed", slug: "gala-bobo", title: "Gala Bobo", date: "2026-12-30", status: "PUBLISHED",
  ticket_types: [{ id: "tt-c", name: "Std", price: 1000, available: 10, sales_enabled: false }],
};

function cineDates() {
  const rows = [];
  const times = ["10:00", "13:00", "16:00", "19:00"];
  let n = 0;
  for (let d = 24; d <= 31 && n < 32; d++) for (const t of times) rows.push({ id: "cd-" + d + "-" + t.slice(0, 2), event_id: "ev-cine", date: "2026-12-" + d, start_time: t + ":00", end_time: null, status: "active" }), n++;
  for (let d = 1; d <= 2; d++) for (const t of times.slice(0, 3)) rows.push({ id: "cd-jan" + d + "-" + t.slice(0, 2), event_id: "ev-cine", date: "2027-01-0" + d, start_time: t + ":00", end_time: null, status: "ACTIVE" });
  return rows;
}
const boboDates = [
  { id: "bd-26", event_id: "ev-bobo", date: "2026-12-26", start_time: "20:00:00", end_time: "23:00:00", status: "active" },
  { id: "bd-27", event_id: "ev-bobo", date: "2026-12-27", start_time: "20:00:00", end_time: "23:00:00", status: "active" },
];

type Harness = { deps: EngineDeps; payments: any[]; events: EventRow[]; outcome: PaymentOutcome; status: PaymentStatus; tiers: Record<string, Tier[]> };

function harness(opts: Partial<Harness> = {}): Harness {
  const h: Harness = {
    payments: [],
    events: opts.events ?? [bobo, cine, old, closedSales],
    outcome: opts.outcome ?? { kind: "started", orderId: "ord-1", paymentId: "pay-1" },
    status: opts.status ?? { status: "pending", title: null },
    tiers: opts.tiers ?? {
      "ev-bobo": [
        { id: "tt-std", name: "Entrée Standard", price: 1000, original: 3000, available: 100, maxPerOrder: null },
        { id: "tt-vip", name: "VIP", price: 2500, original: 5000, available: 50, maxPerOrder: null },
      ],
      "ev-cine": [{ id: "tt-cine", name: "Place", price: 2000, original: null, available: 500, maxPerOrder: 6 }],
    },
    deps: null as any,
  };
  const dates: Record<string, any[]> = { "ev-bobo": boboDates, "ev-cine": cineDates() };
  h.deps = {
    now: () => NOW,
    listEvents: async () => h.events.filter((e) => isEventListable(e, dates[e.id] ?? [], NOW)),
    getEvent: async (id) => h.events.find((e) => e.id === id) ?? null,
    listDates: async (e) => upcomingDates(e, dates[e.id] ?? [], NOW),
    listTiers: async (id) => h.tiers[id] ?? [],
    createPayment: async (req) => { h.payments.push(req); return h.outcome; },
    paymentStatus: async () => h.status,
  };
  return h;
}

let seq = 0;
function text(body: string, from = WA): InboundMessage {
  return { id: "wamid." + (++seq), from, text: body, replyId: null, kind: "text", profileName: "Awa Traoré" };
}
function tap(id: string, title = "", from = WA): InboundMessage {
  return { id: "wamid." + (++seq), from, text: title, replyId: id, kind: id.includes("qty") || id.startsWith("bk:phone") || id.startsWith("bk:check") ? "button" : "list", profileName: null };
}
async function run(h: Harness, s: Session, inputs: InboundMessage[]) {
  let session = s;
  let replies: any[] = [];
  for (const i of inputs) {
    const r = await reduceBooking(session, i, h.deps);
    session = r.session;
    replies = r.replies;
  }
  return { session, replies };
}
const bodyOf = (m: any) => m.body as string;

describe("phone normalization and operator detection", () => {
  it("normalizes Burkina numbers", () => {
    expect(normalizeBfMsisdn("70 12 34 56")).toBe("22670123456");
    expect(normalizeBfMsisdn("070123456")).toBe("22670123456");
    expect(normalizeBfMsisdn("+226 70 12 34 56")).toBe("22670123456");
    expect(normalizeBfMsisdn("0022670123456")).toBe("22670123456");
    expect(normalizeBfMsisdn("01 23 45 67")).toBe("22601234567");
    expect(normalizeBfMsisdn("1234")).toBeNull();
  });
  it("detects Orange, Moov and Telecel prefixes", () => {
    for (const p of ["04", "05", "06", "07", "44", "45", "46", "54", "55", "56", "57", "64", "65", "66", "67", "74", "75", "76", "77"]) expect(detectOperator("226" + p + "123456")).toBe("ORANGE");
    for (const p of ["01", "02", "03", "50", "51", "52", "53", "60", "61", "62", "63", "70", "71", "72", "73"]) expect(detectOperator("226" + p + "123456")).toBe("MOOV");
    for (const p of ["58", "68", "69", "78", "79"]) expect(detectOperator(p + "123456")).toBe("TELECEL");
    expect(detectOperator("22680123456")).toBeNull();
  });
});

describe("Orange Money USSD and formatting", () => {
  it("formats the USSD code with the exact amount", () => {
    expect(orangeUssdCode(2000)).toBe("*144*4*6*2000#");
    expect(orangeUssdCode(1500.4)).toBe("*144*4*6*1500#");
  });
  it("formats FCFA with thousands spaces", () => {
    expect(formatFcfa(1000)).toBe("1 000 F");
    expect(formatFcfa(25000)).toBe("25 000 F");
  });
  it("parses quantities and OTP codes", () => {
    expect(parseQuantity("2")).toBe(2);
    expect(parseQuantity("3 billets")).toBe(3);
    expect(parseQuantity("11")).toBeNull();
    expect(parseQuantity("0")).toBeNull();
    expect(parseOtp("123 456")).toBe("123456");
    expect(parseOtp("12345")).toBeNull();
  });
});

describe("dates", () => {
  const d = (n: number): DateOption[] => Array.from({ length: n }, (_, i) => ({ id: "d" + i, day: "2026-12-" + String(24 + (i % 8)).padStart(2, "0"), start_time: "1" + (i % 9) + ":00", end_time: null }));
  it("auto-selects one date, lists up to 10, groups by day above 10", () => {
    expect(planDateSelection([]).mode).toBe("none");
    expect(planDateSelection(d(1)).mode).toBe("auto");
    expect(planDateSelection(d(2)).mode).toBe("list");
    expect(planDateSelection(d(10)).mode).toBe("list");
    const many = planDateSelection(upcomingDates(cine, cineDates(), NOW));
    expect(many.mode).toBe("days");
    if (many.mode === "days") expect(many.days.length).toBeLessThanOrEqual(10);
  });
  it("labels dates without shifting the calendar day", () => {
    expect(dateLabel({ id: "x", day: "2026-12-26", start_time: "20:00:00", end_time: null })).toBe("sam. 26 déc. · 20h");
  });
  it("keeps a date listed until 12h after it ends", () => {
    // ends 20 Dec 23:00 -> closes 21 Dec 11:00
    expect(withinListingWindow("2026-12-20", Date.UTC(2026, 11, 21, 10, 59), "20:00", "23:00")).toBe(true);
    expect(withinListingWindow("2026-12-20", Date.UTC(2026, 11, 21, 11, 0), "20:00", "23:00")).toBe(false);
    // no end time: end of day = next midnight, closes at 12:00 the next day
    expect(withinListingWindow("2026-12-20", Date.UTC(2026, 11, 21, 11, 59), "20:00", null)).toBe(true);
    expect(withinListingWindow("2026-12-20", Date.UTC(2026, 11, 21, 12, 0), "20:00", null)).toBe(false);
  });
});

describe("event listing and deep links", () => {
  it("filters delisted events, closed sales and sold-out events", async () => {
    const h = harness();
    const list = await h.deps.listEvents();
    expect(list.map((e) => e.id).sort()).toEqual(["ev-bobo", "ev-cine"]);
    expect(isEventListable({ ...bobo, status: "DRAFT" }, boboDates, NOW)).toBe(false);
  });
  it("matches a keyword or slug to events", () => {
    const events = [bobo, cine];
    expect(matchEventsByKeyword("bobo", events).map((e) => e.id)).toEqual(["ev-bobo"]);
    expect(matchEventsByKeyword("cine-burkina", events).map((e) => e.id)).toEqual(["ev-cine"]);
    expect(matchEventsByKeyword("Ciné", events).map((e) => e.id)).toEqual(["ev-cine"]);
    expect(matchEventsByKeyword("menu", events)).toEqual([]);
    expect(matchEventsByKeyword("jazz", events)).toEqual([]);
  });
  it("deep link 'bobo' opens Bobo Ambiance and asks the date", async () => {
    const h = harness();
    const r = await reduceBooking(emptySession(WA), text("bobo"), h.deps);
    expect(r.session.event_id).toBe("ev-bobo");
    expect(r.session.step).toBe("choose_date");
    expect(r.replies[0].type).toBe("buttons");
    expect((r.replies[0] as any).buttons).toEqual([
      { id: "bk:date:bd-26", title: "sam. 26 déc. · 20h" },
      { id: "bk:date:bd-27", title: "dim. 27 déc. · 20h" },
      { id: "bk:menu", title: "Autres événements" },
    ]);
  });
  it("'menu' lists events", async () => {
    const h = harness();
    const r = await reduceBooking(emptySession(WA), text("Bonjour"), h.deps);
    expect(r.session.step).toBe("choose_event");
    expect((r.replies[0] as any).rows.map((x: any) => x.id)).toEqual(["bk:event:ev-bobo", "bk:event:ev-cine"]);
  });
});

describe("multi-date events", () => {
  it("Ciné Burkina: day first, then time", async () => {
    const h = harness();
    let r = await run(h, emptySession(WA), [tap("bk:event:ev-cine")]);
    expect(r.session.step).toBe("choose_day");
    expect((r.replies[0] as any).buttons[0]).toEqual({ id: "bk:open:ev-cine", title: "Voir les dates" });
    r = await run(h, r.session, [tap("bk:open:ev-cine")]);
    expect((r.replies[0] as any).rows[0].id).toMatch(/^bk:day:2026-12-/);
    r = await run(h, r.session, [tap("bk:day:2026-12-26")]);
    expect(r.session.step).toBe("choose_date");
    expect((r.replies[0] as any).rows.map((x: any) => x.title)).toEqual(["10h", "13h", "16h", "19h"]);
    r = await run(h, r.session, [tap("bk:date:cd-26-16")]);
    expect(r.session.step).toBe("choose_tier");
    expect(r.session.event_date_id).toBe("cd-26-16");
  });
  it("single upcoming date is auto-selected", async () => {
    const single = { ...bobo, id: "ev-one" };
    const h = harness({ events: [single] });
    h.deps.listDates = async () => [{ id: "only", day: "2026-12-26", start_time: "20:00", end_time: null }];
    h.tiers["ev-one"] = h.tiers["ev-bobo"];
    const r = await run(h, emptySession(WA), [tap("bk:event:ev-one")]);
    expect(r.session.step).toBe("choose_tier");
    expect(r.session.event_date_id).toBe("only");
  });
});

async function toPhoneConfirm(h: Harness, from = WA) {
  return await run(h, emptySession(from), [text("bobo", from), tap("bk:date:bd-26", "", from), tap("bk:tier:tt-std", "", from), tap("bk:qty:2", "", from)]);
}

describe("tiers, promo prices and quantity", () => {
  it("shows the live promo price", async () => {
    const h = harness();
    const r = await run(h, emptySession(WA), [text("bobo"), tap("bk:date:bd-26")]);
    const rows = (r.replies[0] as any).rows;
    expect(rows[0].description).toBe("1 000 F (au lieu de 3 000 F)");
    expect(rows[1].description).toBe("2 500 F (au lieu de 5 000 F)");
  });
  it("offers 1, 2, 3 buttons and accepts a typed quantity", async () => {
    const h = harness();
    let r = await run(h, emptySession(WA), [text("bobo"), tap("bk:date:bd-26"), tap("bk:tier:tt-vip")]);
    expect((r.replies[0] as any).buttons.map((b: any) => b.title)).toEqual(["1", "2", "3"]);
    r = await run(h, r.session, [text("4")]);
    expect(r.session.quantity).toBe(4);
    expect(r.session.total_amount).toBe(10000);
    expect(r.session.step).toBe("confirm_phone");
  });
  it("refuses a quantity above the limit", async () => {
    const h = harness();
    let r = await run(h, emptySession(WA), [text("cine"), tap("bk:day:2026-12-26"), tap("bk:date:cd-26-16"), tap("bk:tier:tt-cine")]);
    r = await run(h, r.session, [text("8")]); // max_per_order 6
    expect(r.session.step).toBe("choose_quantity");
  });
});

describe("Mobile Money payment", () => {
  it("Moov: confirming the WhatsApp number starts the push payment", async () => {
    const h = harness();
    let r = await toPhoneConfirm(h);
    expect(r.session.step).toBe("confirm_phone");
    expect(bodyOf(r.replies[0])).toContain("Moov Money");
    r = await run(h, r.session, [tap("bk:phone:wa", "Oui, ce numéro")]);
    expect(h.payments).toHaveLength(1);
    expect(h.payments[0]).toMatchObject({ provider: "moov-money", phone: WA, quantity: 2, amount: 2000, eventDateId: "bd-26", ticketTypeId: "tt-std" });
    expect(r.session.step).toBe("awaiting_payment");
    expect(r.session.order_id).toBe("ord-1");
    expect(bodyOf(r.replies[0])).toContain("PIN Moov Money");
  });
  it("Orange: asks for the OTP, then pays with the code", async () => {
    const h = harness();
    let r = await toPhoneConfirm(h, WA_ORANGE);
    r = await run(h, r.session, [tap("bk:phone:wa", "Oui, ce numéro", WA_ORANGE)]);
    expect(h.payments).toHaveLength(0);
    expect(r.session.step).toBe("orange_otp");
    expect(bodyOf(r.replies[0])).toContain("*144*4*6*2000#");
    r = await run(h, r.session, [text("654321", WA_ORANGE)]);
    expect(h.payments).toHaveLength(1);
    expect(h.payments[0]).toMatchObject({ provider: "orange-money-bf", otp: "654321", phone: WA_ORANGE });
    expect(r.session.step).toBe("awaiting_payment");
  });
  it("another typed number: Telecel refused, Orange accepted", async () => {
    const h = harness();
    let r = await toPhoneConfirm(h);
    r = await run(h, r.session, [tap("bk:phone:other", "Autre numéro")]);
    expect(r.session.step).toBe("enter_phone");
    r = await run(h, r.session, [text("78 12 34 56")]);
    expect(bodyOf(r.replies[0])).toContain("Telecel");
    r = await run(h, r.session, [text("76 12 34 56")]);
    expect(r.session.step).toBe("orange_otp");
    expect(r.session.payer_phone).toBe("22676123456");
  });
  it("SOLD_OUT returns to the tiers", async () => {
    const h = harness({ outcome: { kind: "sold_out" } });
    let r = await toPhoneConfirm(h);
    r = await run(h, r.session, [tap("bk:phone:wa")]);
    expect(r.session.step).toBe("choose_tier");
    expect(bodyOf(r.replies[0])).toContain("il ne reste plus assez de billets");
  });
  it("PRICE_CHANGED shows the new prices", async () => {
    const h = harness({ outcome: { kind: "price_changed" } });
    let r = await toPhoneConfirm(h);
    h.tiers["ev-bobo"][0] = { ...h.tiers["ev-bobo"][0], price: 1500 };
    r = await run(h, r.session, [tap("bk:phone:wa")]);
    expect(r.session.step).toBe("choose_tier");
    expect(bodyOf(r.replies[0])).toContain("prix");
    expect((r.replies[0] as any).rows[0].description).toContain("1 500 F");
  });
  it("PROVIDER_MISMATCH asks for another number", async () => {
    const h = harness({ outcome: { kind: "provider_mismatch" } });
    let r = await toPhoneConfirm(h);
    r = await run(h, r.session, [tap("bk:phone:wa")]);
    expect(r.session.step).toBe("enter_phone");
  });
  it("a refused Orange OTP asks for a new code", async () => {
    const h = harness({ outcome: { kind: "invalid_otp", message: "Ce code n'a pas été accepté." } });
    let r = await toPhoneConfirm(h, WA_ORANGE);
    r = await run(h, r.session, [tap("bk:phone:wa", "", WA_ORANGE), text("111111", WA_ORANGE)]);
    expect(r.session.step).toBe("orange_otp");
    expect(bodyOf(r.replies[0])).toContain("*144*4*6*2000#");
  });
});

describe("payment status check", () => {
  async function waiting(h: Harness) {
    const r = await toPhoneConfirm(h);
    return await run(h, r.session, [tap("bk:phone:wa")]);
  }
  it("completed: hands the order over to ticket delivery", async () => {
    const h = harness({ status: { status: "completed", title: "Festival Bobo Ambiance" } });
    const w = await waiting(h);
    const r = await reduceBooking(w.session, tap("bk:check", "Vérifier paiement"), h.deps);
    expect(r.replies).toEqual([]);
    expect(r.watch).toEqual({ mode: "ready", orderId: "ord-1" });
  });
  it("pending: keeps the check button", async () => {
    const h = harness();
    const w = await waiting(h);
    const r = await run(h, w.session, [tap("bk:check")]);
    expect(r.session.step).toBe("awaiting_payment");
    expect((r.replies[0] as any).buttons[0].id).toBe("bk:check");
  });
  it("failed: offers retry", async () => {
    const h = harness({ status: { status: "failed", title: null } });
    const w = await waiting(h);
    const r = await run(h, w.session, [tap("bk:check")]);
    expect((r.replies[0] as any).buttons.map((b: any) => b.id)).toContain("bk:retry");
  });
});

describe("support handoff", () => {
  it("'aide' pauses and shares the support number", async () => {
    const h = harness();
    const r = await run(h, emptySession(WA), [text("bobo"), text("aide")]);
    expect(r.session.step).toBe("support");
    expect(bodyOf(r.replies[0])).toContain("+226 74 75 08 15");
    expect((r.replies[0] as any).buttons[0].id).toBe("bk:resume");
    const back = await run(h, r.session, [tap("bk:resume", "Réserver un billet")]);
    expect(back.session.step).toBe("choose_date");
    expect(back.session.event_id).toBe("ev-bobo");
  });
});

describe("deduplication and inbound parsing", () => {
  it("keeps the last 50 message ids", () => {
    let ids: string[] = [];
    for (let i = 0; i < 60; i++) ids = rememberMessageId(ids, "m" + i);
    expect(ids).toHaveLength(50);
    expect(alreadyProcessed(ids, "m59")).toBe(true);
    expect(alreadyProcessed(ids, "m0")).toBe(false);
  });
  it("parses text, button and list replies", () => {
    const payload = { entry: [{ changes: [{ value: { contacts: [{ wa_id: WA, profile: { name: "Awa" } }], messages: [
      { id: "a", from: WA, type: "text", text: { body: "bobo" } },
      { id: "b", from: WA, type: "interactive", interactive: { type: "button_reply", button_reply: { id: "bk:qty:2", title: "2" } } },
      { id: "c", from: WA, type: "interactive", interactive: { type: "list_reply", list_reply: { id: "bk:event:ev-bobo", title: "Bobo" } } },
    ] } }] }] };
    const msgs = parseInboundMessages(payload);
    expect(msgs.map((m) => [m.kind, m.replyId])).toEqual([["text", null], ["button", "bk:qty:2"], ["list", "bk:event:ev-bobo"]]);
    expect(msgs[0].profileName).toBe("Awa");
    expect(parseInboundMessages({ entry: [{ changes: [{ value: { statuses: [{ id: "s" }] } }] }] })).toEqual([]);
  });
  it("builds valid interactive payloads", () => {
    const list = buildOutgoingPayload(WA, { type: "list", body: "x", button: "Choisir", rows: [{ id: "a", title: "A" }] }) as any;
    expect(list.interactive.action.sections[0].rows[0].id).toBe("a");
    const btn = buildOutgoingPayload(WA, { type: "buttons", body: "x", buttons: [{ id: "b", title: "B" }] }) as any;
    expect(btn.interactive.action.buttons[0].reply.id).toBe("b");
  });
});

describe("payment request to create-pawapay-payment", () => {
  it("sends the live fields and a @temba.temp buyer_email so the guest order passes order_user_or_guest_check", () => {
    const body = buildPaymentBody({ eventId: "e", eventDateId: "d", ticketTypeId: "t", quantity: 2, amount: 2000, phone: WA, provider: "moov-money", description: "x" });
    expect(body).toEqual({ buyer_email: WA + "@temba.temp", create_order: true, event_id: "e", event_date_id: "d", ticket_quantities: { t: 2 }, amount_major: 2000, currency: "XOF", phone: WA, provider: "moov-money", payment_method: "mobile_money", price_mode: "effective", description: "x" });
    const orange = buildPaymentBody({ eventId: "e", eventDateId: null, ticketTypeId: "t", quantity: 1, amount: 1000, phone: "+" + WA_ORANGE, provider: "orange-money-bf", otp: "123456", description: "x" });
    expect(orange.preAuthorisationCode).toBe("123456");
    // Placeholder domain: finalize-order treats @temba.temp as "no real e-mail" and delivers on WhatsApp.
    expect(orange.buyer_email).toBe(WA_ORANGE + "@temba.temp");
    expect(String(orange.buyer_email).endsWith("@temba.temp")).toBe(true);
  });
  it("builds the placeholder from digits only and skips it when there is no usable phone", () => {
    expect(guestPlaceholderEmail("226 57 48 56 67")).toBe("22657485667@temba.temp");
    expect(guestPlaceholderEmail("")).toBeNull();
    expect(guestPlaceholderEmail(null)).toBeNull();
    const body = buildPaymentBody({ eventId: "e", eventDateId: null, ticketTypeId: "t", quantity: 1, amount: 1000, phone: "", provider: "moov-money", description: "x" });
    expect("buyer_email" in body).toBe(false);
  });
  it("classifies live responses", () => {
    expect(classifyPaymentResponse(200, { payment_id: "p", order_id: "o", status: "ACCEPTED" })).toEqual({ kind: "started", orderId: "o", paymentId: "p" });
    expect(classifyPaymentResponse(200, { status: "PRE_AUTH_REQUIRED", requires_otp: true }).kind).toBe("pre_auth_required");
    expect(classifyPaymentResponse(409, { status: "SOLD_OUT", code: "SOLD_OUT" }).kind).toBe("sold_out");
    expect(classifyPaymentResponse(409, { status: "PRICE_CHANGED", code: "PRICE_CHANGED" }).kind).toBe("price_changed");
    expect(classifyPaymentResponse(400, { status: "ERROR", error_code: "PROVIDER_MISMATCH" }).kind).toBe("provider_mismatch");
    expect(classifyPaymentResponse(400, { status: "ERROR", error_code: "INVALID_OTP_CODE", message: "Ce code n'a pas été accepté." }).kind).toBe("invalid_otp");
    expect(classifyPaymentResponse(400, { success: false, error: "Missing required field: phone" }).kind).toBe("error");
  });
});

describe("guest order WhatsApp fields after payment start", () => {
  function ordersDb(orders: any[], fail = false) {
    const calls: any[] = [];
    return {
      calls,
      from(table: string) {
        const filters: ((r: any) => boolean)[] = [];
        let patch: any = null;
        const chain: any = {
          update: (p: any) => ((patch = p), chain),
          eq: (c: string, v: any) => (filters.push((r) => r[c] === v), chain),
          is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), chain),
          then: (res: any, rej: any) => {
            calls.push({ table, patch });
            if (fail) return Promise.resolve({ error: { message: "boom" } }).then(res, rej);
            orders.filter((r) => filters.every((f) => f(r))).forEach((r) => Object.assign(r, patch));
            return Promise.resolve({ error: null }).then(res, rej);
          },
        };
        return chain;
      },
    };
  }

  it("marks the guest order whatsapp_opt_in with the buyer's WhatsApp number in E.164", async () => {
    const orders = [{ id: "o1", user_id: null, whatsapp_opt_in: false, whatsapp_phone: null }];
    const db = ordersDb(orders);
    await markOrderWhatsAppBuyer(db, "o1", "22670123456");
    expect(orders[0]).toMatchObject({ whatsapp_opt_in: true, whatsapp_phone: "+22670123456" });
  });

  it("never touches an account order and never throws on a DB error", async () => {
    const orders = [{ id: "o2", user_id: "u1", whatsapp_opt_in: false, whatsapp_phone: null }];
    await markOrderWhatsAppBuyer(ordersDb(orders), "o2", WA);
    expect(orders[0].whatsapp_opt_in).toBe(false);
    await expect(markOrderWhatsAppBuyer(ordersDb([], true), "o3", WA)).resolves.toBeUndefined();
  });

  it("createPayment sends buyer_email @temba.temp and records the WhatsApp buyer on the new order", async () => {
    const orders = [{ id: "o9", user_id: null, whatsapp_opt_in: false, whatsapp_phone: null }];
    const db = ordersDb(orders);
    const bodies: any[] = [];
    const fetchFn = (async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ payment_id: "p9", order_id: "o9", status: "ACCEPTED" }), { status: 200 });
    }) as any;
    const deps = makeEngineDeps({ supabase: db, send: async () => {}, supabaseUrl: "https://x", serviceRoleKey: "k", now: () => NOW, fetchFn } as any);
    const out = await deps.createPayment({ eventId: "e", eventDateId: null, ticketTypeId: "t", quantity: 1, amount: 1000, phone: "22657485667", provider: "orange-money-bf", otp: "123456", description: "x", buyerWhatsApp: WA });
    expect(out).toEqual({ kind: "started", orderId: "o9", paymentId: "p9" });
    expect(bodies[0].buyer_email).toBe("22657485667@temba.temp");
    expect(orders[0]).toMatchObject({ whatsapp_opt_in: true, whatsapp_phone: "+22670123456" });
  });

  it("does not mark the order when the payment did not start", async () => {
    const db = ordersDb([]);
    const fetchFn = (async () => new Response(JSON.stringify({ status: "ERROR", error_code: "INVALID_OTP_CODE" }), { status: 400 })) as any;
    const deps = makeEngineDeps({ supabase: db, send: async () => {}, supabaseUrl: "https://x", serviceRoleKey: "k", now: () => NOW, fetchFn } as any);
    const out = await deps.createPayment({ eventId: "e", eventDateId: null, ticketTypeId: "t", quantity: 1, amount: 1000, phone: WA, provider: "orange-money-bf", otp: "000000", description: "x" });
    expect(out.kind).toBe("invalid_otp");
    expect(db.calls).toHaveLength(0);
  });
});

describe("handler dedup with the sessions table", () => {
  function fakeSupabase(tables: Record<string, any[]>) {
    return {
      from(table: string) {
        const rows = (tables[table] ||= []);
        const filters: ((r: any) => boolean)[] = [];
        let mode = "select";
        let patch: any = null;
        const run = () => {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          if (mode === "update") hit.forEach((r) => Object.assign(r, patch));
          return { data: hit.map((r) => ({ ...r })), error: null };
        };
        const chain: any = {
          select: () => chain,
          eq: (c: string, v: any) => (filters.push((r) => r[c] === v), chain),
          in: (c: string, vs: any[]) => (filters.push((r) => vs.includes(r[c])), chain),
          is: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
          then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
          insert: (p: any) => {
            if (rows.some((r) => r.phone === p.phone)) return Promise.resolve({ error: { code: "23505" } });
            rows.push({ ...p });
            return Promise.resolve({ error: null });
          },
          update: (p: any) => ((mode = "update"), (patch = p), chain),
        };
        return chain;
      },
      rpc: async () => ({ data: [], error: null }),
    };
  }
  const inbound = (id: string, body: string) => ({ entry: [{ changes: [{ value: { messages: [{ id, from: WA, type: "text", text: { body } }] } }] }] });

  it("a repeated Meta message id is handled once", async () => {
    const tables: Record<string, any[]> = { whatsapp_booking_sessions: [], events: [bobo], event_dates: boboDates, ticket_types: bobo.ticket_types as any[] };
    const sent: any[] = [];
    const deps = { supabase: fakeSupabase(tables), send: async (_to: string, m: any) => { sent.push(m); }, supabaseUrl: "https://x", serviceRoleKey: "k", now: () => NOW };
    expect(await handleBookingMessages(inbound("wamid.same", "menu"), deps)).toBe(1);
    expect(await handleBookingMessages(inbound("wamid.same", "menu"), deps)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(tables.whatsapp_booking_sessions[0].processed_message_ids).toEqual(["wamid.same"]);
  });
  it("STOP is left to the existing opt-out handling", async () => {
    const tables: Record<string, any[]> = { whatsapp_booking_sessions: [] };
    const sent: any[] = [];
    const deps = { supabase: fakeSupabase(tables), send: async (_to: string, m: any) => { sent.push(m); }, supabaseUrl: "https://x", serviceRoleKey: "k", now: () => NOW };
    expect(await handleBookingMessages(inbound("wamid.stop", "STOP"), deps)).toBe(0);
    expect(sent).toHaveLength(0);
  });
});

describe("French copy uses vous", () => {
  function collect(obj: any, out: string[] = []): string[] {
    for (const v of Object.values(obj)) {
      if (typeof v === "string") out.push(v);
      else if (typeof v === "function") {
        for (const args of [["Awa"], ["bobo"], ["x", "y"], [3], ["70 12 34 56", "TELECEL"], ["s", "70 12 34 56", "MOOV"], ["2 000 F", "70 12 34 56"], ["Titre", "sam."], ["Titre", null], ["r"]]) {
          try { const r = v(...args); if (typeof r === "string") out.push(r); } catch { /* other arity */ }
        }
      } else if (v && typeof v === "object") collect(v, out);
    }
    return out;
  }
  it("never uses tu / ton / tes / toi", () => {
    const all = collect(COPY);
    expect(all.length).toBeGreaterThan(30);
    for (const s of all) {
      expect(s, s).not.toMatch(/\b(tu|ton|ta|tes|toi|te|t')\b/i);
      expect(s, s).not.toMatch(/\b(choisis|envoie|réserve|reserve|compose|valide|touche|indique|réessaie)\b/);
    }
  });
});
