// Vitest: WhatsApp booking UX: auto-confirmation after the code, editable name and number, ticket image in the
// chat, event card with the real poster, app invitation, and Meta's size limits.
import { inflateSync } from "node:zlib";
import { describe, it, expect } from "vitest";
import {
  APP_STORE_URL, COPY, PLAY_STORE_URL,
  buildOutgoingPayload, buttonDateLabel, buttonsMessage, cleanBuyerName, emptySession, eventPlace, formatContactPhone,
  fromPriceLine, parseInboundMessages, reduceBooking, waIdToE164,
  type EngineDeps, type EventRow, type InboundMessage, type OutMessage, type PaymentOutcome, type PaymentStatus, type Session,
} from "../supabase/functions/whatsapp-webhook/bookingCore.ts";
import { handleBookingMessages, readFromPrice, saveGuestBuyer, whatsappPosterUrl } from "../supabase/functions/whatsapp-webhook/bookingHandler.ts";
import { QUIET_MS, WATCH_MS, claimDelivery, deliverTickets, watchPayment, type ChatDeps, type ChatTicket } from "../supabase/functions/whatsapp-webhook/ticketChat.ts";
import { makeImageUploader, makeTyping } from "../supabase/functions/whatsapp-webhook/whatsappClient.ts";
import { drawTicket, drawableText, renderTicketPng } from "../supabase/functions/whatsapp-webhook/ticketImage.ts";
import * as appLinks from "../src/config/appLinks";

const NOW = Date.UTC(2026, 11, 24, 10, 30, 0);
const ORANGE = "22676123456";
const US = "19174038532";
const POSTER = "https://cdn.example.org/bobo.jpg";

const bobo: EventRow = {
  id: "ev", slug: "bobo-ambiance", title: "Festival Bobo Ambiance – 5e édition", date: "2026-12-26", time: "16:00", city: "Bobo-Dioulasso",
  venue: "Maison de la Culture de Bobo-Dioulasso", location: "Maison de la Culture de Bobo-Dioulasso, Bobo-Dioulasso", image_url: POSTER, status: "PUBLISHED",
  ticket_types: [{ id: "tt", name: "Entrée Standard ", price: 3000, available: 100, sales_enabled: true }],
};
const DATES = [
  { id: "d26", day: "2026-12-26", start_time: "16:00", end_time: "02:00" },
  { id: "d27", day: "2026-12-27", start_time: "16:00", end_time: "02:00" },
];

function engine(over: Partial<EngineDeps> & { outcome?: PaymentOutcome; status?: PaymentStatus } = {}) {
  const payments: any[] = [];
  const { outcome, status, ...rest } = over;
  const deps: EngineDeps = {
    now: () => NOW,
    listEvents: async () => [bobo],
    getEvent: async () => bobo,
    listDates: async () => DATES,
    listTiers: async () => [{ id: "tt", name: "Entrée Standard", price: 1000, original: 3000, available: 100, maxPerOrder: null }],
    createPayment: async (req) => { payments.push(req); return outcome ?? { kind: "started", orderId: "ord", paymentId: "pay" }; },
    paymentStatus: async () => status ?? { status: "pending", title: null },
    posterUrl: async (e) => e.image_url ?? null,
    fromPrice: async () => ({ price: 1000, original: 3000, percent: 66, endsAt: "2026-12-25T09:18:00+00:00" }),
    ...rest,
  };
  return { deps, payments };
}

let n = 0;
const msg = (from: string, body: string, replyId: string | null = null, profileName: string | null = "Awa Traoré 😎"): InboundMessage =>
  ({ id: "m" + ++n, from, text: body, replyId, kind: replyId ? "button" : "text", profileName });

async function play(deps: EngineDeps, from: string, steps: (string | { tap: string })[], start?: Session) {
  let session = start ?? emptySession(from);
  let last: any = null;
  const all: OutMessage[] = [];
  for (const s of steps) {
    last = await reduceBooking(session, typeof s === "string" ? msg(from, s) : msg(from, "", s.tap), deps);
    session = last.session;
    all.push(...last.replies);
  }
  return { session, last, all, body: String(last.replies[0]?.body ?? "") };
}
const TO_RECAP = ["bobo", { tap: "bk:date:d26" }, { tap: "bk:tier:tt" }, { tap: "bk:qty:1" }];

/** Small in-memory Supabase: filters, select-after-update, insert. */
function db(tables: Record<string, any[]>) {
  return {
    tables,
    from(table: string) {
      const rows = (tables[table] ||= []);
      const f: ((r: any) => boolean)[] = [];
      let patch: any = null;
      const exec = () => {
        const hit = rows.filter((r) => f.every((x) => x(r)));
        if (patch) hit.forEach((r) => Object.assign(r, patch));
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const c: any = {
        select: () => c, order: () => c, limit: () => c,
        eq: (k: string, v: any) => (f.push((r) => r[k] === v), c),
        is: (k: string, v: any) => (f.push((r) => (r[k] ?? null) === v), c),
        in: (k: string, v: any[]) => (f.push((r) => v.includes(r[k])), c),
        update: (p: any) => ((patch = p), c),
        insert: async (p: any) => { rows.push({ id: "new", ...p }); return { error: null }; },
        maybeSingle: async () => ({ data: exec().data[0] ?? null, error: null }),
        then: (ok: any, no: any) => Promise.resolve(exec()).then(ok, no),
      };
      return c;
    },
    rpc: async () => ({ data: [], error: null }),
  };
}

const TICKET_ID = "36a38050-7313-43db-adfb-000000000001";
function paidDb(count = 1, over: Record<string, any[]> = {}) {
  return db({
    whatsapp_booking_sessions: [{ phone: ORANGE, step: "awaiting_payment", order_id: "ord", payment_id: "pay", state: { buyer_name: "Awa Traoré" }, processed_message_ids: [], updated_at: new Date(NOW).toISOString() }],
    orders: [{ id: "ord", event_id: "ev", event_date_id: "d26", status: "COMPLETED" }],
    payments: [{ id: "pay", order_id: "ord", status: "completed" }],
    tickets: Array.from({ length: count }, (_, i) => ({ id: TICKET_ID.slice(0, -1) + (i + 1), order_id: "ord", status: "VALID", ticket_type_id: "tt", event_date_id: "d26", unit_price_paid: 1000, created_at: "2026-12-24T10:30:20Z", qr_code: "Temba:7558c736-0000-0000-0000-000000000000" })),
    events: [{ ...bobo }],
    ticket_types: [{ id: "tt", event_id: "ev", name: "Entrée Standard ", price: 3000 }],
    event_dates: [{ id: "d26", event_id: "ev", date: "2026-12-26", start_time: "16:00" }],
    guest_orders: [{ order_id: "ord", name: "Awa Traoré", phone: "+" + ORANGE }],
    ...over,
  });
}
function chat(supabase: any, over: Partial<ChatDeps> = {}) {
  const sent: any[] = [], rendered: ChatTicket[] = [], slept: number[] = [];
  const deps: ChatDeps = {
    supabase,
    send: async (_to, m) => { sent.push(m); },
    renderTicket: async (t) => { rendered.push(t); return new Uint8Array([1]); },
    uploadImage: async () => "media-" + rendered.length,
    getLink: async () => "tok",
    now: () => NOW,
    sleep: async (ms) => { slept.push(ms); },
    ...over,
  };
  return { deps, sent, rendered, slept };
}

describe("WhatsApp name and number", () => {
  it("reads contacts[0].profile.name and uses it with the WhatsApp number in the recap", async () => {
    const [m] = parseInboundMessages({ entry: [{ changes: [{ value: { contacts: [{ wa_id: ORANGE, profile: { name: "Awa Traoré" } }], messages: [{ id: "x", from: ORANGE, type: "text", text: { body: "bobo" } }] } }] }] });
    expect(m.profileName).toBe("Awa Traoré");
    const r = await play(engine().deps, ORANGE, TO_RECAP);
    expect(r.session.step).toBe("confirm_phone");
    expect(r.session.state).toMatchObject({ buyer_name: "Awa Traoré", buyer_phone: "+" + ORANGE });
    expect(r.body).toContain("Nom : Awa Traoré\nTéléphone : +226 76 12 34 56\nPaiement : 76 12 34 56 (Orange Money)");
    expect(r.last.replies[0].buttons.map((b: any) => b.title)).toEqual(["Confirmer et payer", "Changer le nom", "Changer le numéro"]);
  });

  it("changes the name, then goes back to the recap; the WhatsApp name does not overwrite it", async () => {
    const e = engine();
    let r = await play(e.deps, ORANGE, [...TO_RECAP, { tap: "bk:edit:name" }]);
    expect(r.session.step).toBe("edit_name");
    r = await play(e.deps, ORANGE, ["123"], r.session);
    expect(r.body).toBe(COPY.badName);
    r = await play(e.deps, ORANGE, ["Fatou  N'Diaye"], r.session);
    expect(r.session.step).toBe("confirm_phone");
    expect(r.body).toContain("Nom : Fatou N'Diaye");
    r = await play(e.deps, ORANGE, [{ tap: "bk:confirm" }, "654321"], r.session);
    expect(e.payments[0]).toMatchObject({ buyerName: "Fatou N'Diaye", contactPhone: "+" + ORANGE, phone: ORANGE, otp: "654321" });
  });

  it("changes the ticket number without touching the payment number", async () => {
    const e = engine();
    let r = await play(e.deps, ORANGE, [...TO_RECAP, { tap: "bk:edit:numbers" }, { tap: "bk:edit:contact" }, "12"]);
    expect(r.body).toBe(COPY.badContact);
    r = await play(e.deps, ORANGE, ["+33 6 12 34 56 78"], r.session);
    expect(r.body).toContain("Téléphone : +33 6 12 34 56 78");
    expect(r.body).toContain("Paiement : 76 12 34 56");
    await play(e.deps, ORANGE, [{ tap: "bk:confirm" }, "654321"], r.session);
    expect(e.payments[0]).toMatchObject({ contactPhone: "+33612345678", phone: ORANGE, buyerWhatsApp: ORANGE });
  });

  it("changes the payment number and returns to the recap before paying", async () => {
    const e = engine();
    const r = await play(e.deps, ORANGE, [...TO_RECAP, { tap: "bk:edit:numbers" }, { tap: "bk:edit:payer" }, "57 48 56 67"]);
    expect(r.session.step).toBe("confirm_phone");
    expect(r.body).toContain("Paiement : 57 48 56 67 (Orange Money)");
    expect(e.payments).toHaveLength(0);
  });

  it("a number from abroad keeps its own contact number and is asked for a Burkina payment number", async () => {
    const e = engine();
    let r = await play(e.deps, US, TO_RECAP);
    expect(r.body).toContain("Téléphone : +1 917 403 8532");
    r = await play(e.deps, US, [{ tap: "bk:confirm" }], r.session);
    expect(r.session.step).toBe("enter_phone");
    r = await play(e.deps, US, ["57485667", "654321"], r.session);
    expect(e.payments[0]).toMatchObject({ phone: "22657485667", contactPhone: "+" + US, buyerWhatsApp: US });
  });

  it("asks for a name when the WhatsApp one has no letters", async () => {
    const e = engine();
    let s = emptySession(ORANGE), body = "";
    for (const m of [msg(ORANGE, "bobo", null, "😎"), msg(ORANGE, "", "bk:date:d26", "😎"), msg(ORANGE, "", "bk:tier:tt", "😎"), msg(ORANGE, "", "bk:qty:1", "😎"), msg(ORANGE, "", "bk:confirm", "😎")]) {
      const r = await reduceBooking(s, m, e.deps);
      s = r.session; body = (r.replies[0] as any).body;
    }
    expect(s.step).toBe("edit_name");
    expect(body).toBe(COPY.askName);
  });

  it("cleans names and formats numbers", () => {
    expect(cleanBuyerName("  𝐀𝐰𝐚 🌸 Traoré ")).toBe("Awa Traoré");
    expect(cleanBuyerName("7")).toBeNull();
    expect(formatContactPhone("+22670123456")).toBe("+226 70 12 34 56");
    expect(waIdToE164(US)).toBe("+" + US);
    expect(waIdToE164("22670123456")).toBe("+22670123456");
  });

  it("saves the buyer in guest_orders, once per order", async () => {
    const d = db({ guest_orders: [] });
    await saveGuestBuyer(d, "ord", { name: "Awa", phone: "+22670123456", email: "22676123456@temba.temp" });
    expect(d.tables.guest_orders[0]).toMatchObject({ order_id: "ord", name: "Awa", phone: "+22670123456", email: "22676123456@temba.temp" });
    await saveGuestBuyer(d, "ord", { name: "Fatou", phone: "+22670123456", email: "x@temba.temp" });
    expect(d.tables.guest_orders).toHaveLength(1);
    expect(d.tables.guest_orders[0].name).toBe("Fatou");
  });
});

describe("after the Orange Money code", () => {
  it("says nothing yet and starts the watch", async () => {
    const r = await play(engine().deps, ORANGE, [...TO_RECAP, { tap: "bk:confirm" }, "654321"]);
    expect(r.last.replies).toEqual([]);
    expect(r.last.watch).toEqual({ mode: "otp", orderId: "ord" });
    expect(r.session.step).toBe("awaiting_payment");
  });

  it("sends the ticket by itself once the payment and the ticket exist, without a pending message", async () => {
    const d = paidDb();
    let checks = 0;
    const c = chat(d);
    await watchPayment(c.deps, { paymentStatus: async () => ({ status: ++checks < 3 ? "pending" : "completed", title: null }) }, ORANGE, { mode: "otp", orderId: "ord" }, true);
    expect(checks).toBe(3);
    expect(c.sent.map((m) => m.type)).toEqual(["text", "image", "text"]);
    expect(d.tables.whatsapp_booking_sessions[0]).toMatchObject({ step: "idle", order_id: null, state: { buyer_name: "Awa Traoré", last_delivered_order: "ord" } });
  });

  it("completed but no ticket yet: keeps waiting for finalize-order", async () => {
    const d = paidDb(0);
    const c = chat(d, { sleep: async (ms) => { if (ms === 2500) d.tables.tickets.push({ id: TICKET_ID, order_id: "ord", status: "VALID", ticket_type_id: "tt" }); } });
    await watchPayment(c.deps, { paymentStatus: async () => ({ status: "completed", title: null }) }, ORANGE, { mode: "otp", orderId: "ord" }, true);
    expect(c.sent.some((m) => m.type === "image")).toBe(true);
  });

  it("still pending: one message with « Vérifier paiement » after the quiet period, then a quiet background watch", async () => {
    const c = chat(paidDb());
    await watchPayment(c.deps, { paymentStatus: async () => ({ status: "pending", title: null }) }, ORANGE, { mode: "otp", orderId: "ord" }, true);
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0].buttons[0]).toEqual({ id: "bk:check", title: "Vérifier paiement" });
    const total = c.slept.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(WATCH_MS);
    expect(total).toBeLessThan(120_000);
  });

  it("without background time it stops after the quiet period", async () => {
    const c = chat(paidDb());
    await watchPayment(c.deps, { paymentStatus: async () => ({ status: "pending", title: null }) }, ORANGE, { mode: "otp", orderId: "ord" }, false);
    expect(c.slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(QUIET_MS + 2500);
    expect(c.sent).toHaveLength(1);
  });

  it("failed: offers to retry and forgets the failed payment", async () => {
    const d = paidDb();
    const c = chat(d);
    await watchPayment(c.deps, { paymentStatus: async () => ({ status: "failed", title: null }) }, ORANGE, { mode: "otp", orderId: "ord" }, true);
    expect(c.sent[0].buttons.map((b: any) => b.id)).toContain("bk:retry");
    expect(d.tables.whatsapp_booking_sessions[0].order_id).toBeNull();
  });

  it("the whole webhook turn: code in, ticket out", async () => {
    const d = paidDb(1, { whatsapp_booking_sessions: [{ phone: ORANGE, step: "orange_otp", event_id: "ev", event_date_id: "d26", ticket_type_id: "tt", quantity: 1, total_amount: 1000, payer_phone: ORANGE, order_id: null, payment_id: null, state: { event_title: "Bobo" }, processed_message_ids: [], updated_at: new Date(NOW).toISOString() }], guest_orders: [] });
    const c = chat(d);
    const typed: string[] = [], jobs: Promise<unknown>[] = [];
    const fetchFn = (async () => new Response(JSON.stringify({ payment_id: "pay", order_id: "ord", status: "ACCEPTED" }))) as any;
    const payload = { entry: [{ changes: [{ value: { contacts: [{ wa_id: ORANGE, profile: { name: "Awa Traoré" } }], messages: [{ id: "w1", from: ORANGE, type: "text", text: { body: "887638" } }] } }] }] };
    await handleBookingMessages(payload, { ...c.deps, now: () => NOW, supabaseUrl: "https://x", serviceRoleKey: "k", fetchFn, typing: async (id) => { typed.push(id); }, background: (j) => { jobs.push(j); } });
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
    expect(typed).toEqual(["w1"]);
    expect(d.tables.guest_orders[0]).toMatchObject({ order_id: "ord", name: "Awa Traoré", phone: "+" + ORANGE });
    expect(c.sent.map((m) => m.type)).toEqual(["text", "image", "text"]);
    expect(c.rendered[0].holder).toBe("Awa Traoré");
  });
});

describe("ticket in the chat", () => {
  it("one image per ticket with the real order data, then the app message", async () => {
    const c = chat(paidDb(2));
    expect(await deliverTickets(c.deps, ORANGE, "ord")).toBe("sent");
    expect(c.sent.map((m) => m.type)).toEqual(["text", "image", "image", "text"]);
    expect(c.rendered[0]).toMatchObject({ id: TICKET_ID, dateLabel: "sam. 26 déc. 2026", timeLabel: "16:00", place: "Maison de la Culture de Bobo-Dioulasso", tierName: "Entrée Standard", holder: "Awa Traoré", price: 1000, ticketCode: "36A38050", index: 1, total: 2 });
    expect(c.sent[1].caption).toBe("Billet 1/2 · Festival Bobo Ambiance – 5e édition\nEntrée Standard · Awa Traoré\nsam. 26 déc. 2026 · 16h\n\nPrésentez ce QR à l'entrée.\nLien de secours : https://tembas.com/t/tok");
    expect(buildOutgoingPayload(ORANGE, c.sent[1])).toMatchObject({ type: "image", image: { id: "media-1" } });
  });

  it("explains the app after the ticket, with the store links of the site and the number of the order", async () => {
    const c = chat(paidDb());
    await deliverTickets(c.deps, ORANGE, "ord");
    const last = c.sent.at(-1);
    expect(c.sent.at(-2).type).toBe("image");
    expect(PLAY_STORE_URL).toBe(appLinks.PLAY_STORE_URL);
    expect(APP_STORE_URL).toBe(appLinks.APP_STORE_URL);
    for (const part of [PLAY_STORE_URL, APP_STORE_URL, "Créez votre compte", "+226 76 12 34 56", "« Mes billets »", "sans connexion"]) expect(last.body).toContain(part);
  });

  it("falls back to the ticket link when an image cannot be drawn, uploaded or sent", async () => {
    for (const broken of [
      { renderTicket: async () => { throw new Error("draw"); } },
      { uploadImage: async () => { throw new Error("upload"); } },
    ] as Partial<ChatDeps>[]) {
      const c = chat(paidDb(), broken);
      expect(await deliverTickets(c.deps, ORANGE, "ord")).toBe("sent");
      expect(c.sent.map((m) => m.type)).toEqual(["text", "text", "text"]);
      expect(c.sent[1].body).toContain("https://tembas.com/t/tok");
    }
    const out: any[] = [];
    const c = chat(paidDb(), { send: async (_t, m) => { if (m.type === "image") throw new Error("send"); out.push(m); } });
    expect(await deliverTickets(c.deps, ORANGE, "ord")).toBe("sent");
    expect(out[1].body).toContain("https://tembas.com/t/tok");
  });

  it("more than 5 tickets: 5 images and the link to all of them", async () => {
    const c = chat(paidDb(7));
    await deliverTickets(c.deps, ORANGE, "ord");
    expect(c.sent.filter((m) => m.type === "image")).toHaveLength(5);
    expect(c.sent[6].body).toContain("https://tembas.com/t/tok");
  });

  it("nothing could be sent: « Vérifier paiement » can try again", async () => {
    const d = paidDb();
    const c = chat(d, { send: async () => { throw new Error("down"); } });
    expect(await deliverTickets(c.deps, ORANGE, "ord")).toBe("failed");
    expect(d.tables.whatsapp_booking_sessions[0]).toMatchObject({ step: "awaiting_payment", order_id: "ord" });
  });

  it("the same order is delivered once, unless the delivery was cut short", async () => {
    const d = paidDb();
    expect(await claimDelivery(d, ORANGE, "ord", NOW)).toBe(true);
    expect(await claimDelivery(d, ORANGE, "ord", NOW + 1000)).toBe(false);
    expect(await claimDelivery(d, ORANGE, "ord", NOW + 61_000)).toBe(true);
    const c = chat(paidDb());
    await deliverTickets(c.deps, ORANGE, "ord");
    expect(await deliverTickets(c.deps, ORANGE, "ord")).toBe("already");
  });

  it("uploads the PNG to the WhatsApp media endpoint", async () => {
    const calls: any[] = [];
    const cfg = { token: "t", phoneNumberId: "123", apiVersion: "v23.0" };
    const fetchFn = (async (url: string, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: "M1" })); }) as any;
    expect(await makeImageUploader(cfg, fetchFn)(new Uint8Array([1, 2]))).toBe("M1");
    expect(calls[0].url).toBe("https://graph.facebook.com/v23.0/123/media");
    expect(calls[0].init.body.get("messaging_product")).toBe("whatsapp");
    expect(calls[0].init.body.get("file").type).toBe("image/png");
    await expect(makeImageUploader(cfg, (async () => new Response("{}", { status: 400 })) as any)(new Uint8Array())).rejects.toThrow("media");
    await makeTyping(cfg, fetchFn)("w1");
    expect(JSON.parse(calls[1].init.body)).toMatchObject({ status: "read", message_id: "w1", typing_indicator: { type: "text" } });
  });

  it("draws a valid PNG with the QR modules in high contrast", async () => {
    const qr = { size: 57, get: (r: number, c: number) => (r + c) % 2 === 0 };
    const input = { eventTitle: "Festival", dateLabel: "sam. 26 déc. 2026", timeLabel: "16:00", place: "Bobo", tierName: "V.I.P", holder: "Awa 😎 Traoré", price: 1000, ticketCode: "36A38050", index: 1, total: 1, qr };
    const png = await renderTicketPng(input);
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer);
    const { width, height, data } = drawTicket(input);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([width, height]);
    const at = png.findIndex((_, i) => png[i] === 73 && png[i + 1] === 68 && png[i + 2] === 65 && png[i + 3] === 84);
    const raw = inflateSync(png.slice(at + 4, at + 4 + view.getUint32(at - 4)));
    expect(raw.length).toBe(height * (width * 3 + 1));
    expect(data.length).toBe(width * height * 3);
    expect(png.length).toBeLessThan(1_000_000);
    expect(drawableText("Awa 😎 Traoré")).toBe("Awa Traoré");
  });
});

describe("event card", () => {
  it("shows the real poster, dates, venue and live promo price", async () => {
    const r = await play(engine().deps, ORANGE, ["bobo"]);
    const p = buildOutgoingPayload(ORANGE, r.last.replies[0]) as any;
    expect(p.interactive.header).toEqual({ type: "image", image: { link: POSTER } });
    expect(p.interactive.body.text).toBe("*Festival Bobo Ambiance – 5e édition*\nsam. 26 déc. et dim. 27 déc. · 16h\nMaison de la Culture de Bobo-Dioulasso\n\nDès 1 000 F CFA (au lieu de 3 000 F · -66 %)\nPromo jusqu'au ven. 25 déc. à 9h18");
  });

  it("uses a text header without a poster and never says Gratuit", async () => {
    const r = await play(engine({ posterUrl: async () => null, fromPrice: async () => null, listTiers: async () => [{ id: "tt", name: "Std", price: 0, original: null, available: 1, maxPerOrder: null }] }).deps, ORANGE, ["bobo"]);
    const p = buildOutgoingPayload(ORANGE, r.last.replies[0]) as any;
    expect(p.interactive.header).toEqual({ type: "text", text: "Temba" });
    expect(p.interactive.body.text).toContain("Prix bientôt disponible");
    expect(JSON.stringify(COPY) + p.interactive.body.text).not.toMatch(/gratuit/i);
    expect(readFromPrice({ from_price: "0" })).toBeNull();
    expect(fromPriceLine({ price: 2000, original: null, percent: null, endsAt: null }, [])).toBe("2 000 F CFA");
  });

  it("only gives Meta a JPEG or PNG poster, otherwise the site's JPEG of it", async () => {
    const head = (types: Record<string, string>) => (async (u: string) => new Response(null, { status: types[u] ? 200 : 404, headers: { "content-type": types[u] ?? "" } })) as any;
    const site = "https://tembas.com/og/e/bobo-ambiance";
    expect(await whatsappPosterUrl({ ...bobo, image_url: "https://a.b/1.jpg" }, head({ "https://a.b/1.jpg": "image/jpeg" }))).toBe("https://a.b/1.jpg");
    expect(await whatsappPosterUrl({ ...bobo, image_url: "https://a.b/2.webp" }, head({ "https://a.b/2.webp": "image/webp", [site]: "image/jpeg" }))).toBe(site);
    expect(await whatsappPosterUrl({ ...bobo, image_url: "https://a.b/3.webp" }, head({}))).toBeNull();
    expect(await whatsappPosterUrl({ ...bobo, image_url: "http://a.b/4.jpg" }, head({ "http://a.b/4.jpg": "image/jpeg" }))).toBeNull();
    expect(await whatsappPosterUrl({ ...bobo, image_url: null }, head({}))).toBeNull();
  });

  it("does not repeat the city", () => {
    expect(eventPlace({ location: "Palais des Sports, Ouagadougou", city: "Ouagadougou" })).toBe("Palais des Sports, Ouagadougou");
    expect(eventPlace(bobo)).toBe("Maison de la Culture de Bobo-Dioulasso");
  });
});

describe("Meta limits", () => {
  it("no reply button is over 20 characters or cut, in the source and in every flow", async () => {
    const { readFileSync } = await import("node:fs");
    const dir = "supabase/functions/whatsapp-webhook/";
    const src = ["bookingCore.ts", "bookingHandler.ts", "ticketChat.ts"].map((f) => readFileSync(dir + f, "utf8")).join("\n");
    // Every { id: ..., title: <literal or COPY.key> } in the code, before buttonsMessage() can cut it.
    const titles = [...src.matchAll(/\{ id: BTN\.[A-Z_]+(?: \+ [\w.]+)?, title: ([^}]+) \}/g)].flatMap((m) =>
      [...m[1].matchAll(/COPY\.(\w+)|"([^"]+)"/g)].map((t) => (t[1] ? String((COPY as any)[t[1]]) : t[2])).filter((t) => t !== "choose_tier"));
    expect(titles.length).toBeGreaterThan(20);
    for (const t of titles) expect(t.length, t).toBeLessThanOrEqual(20);
    for (const month of ["02", "07", "09", "12"]) for (let d = 1; d <= 28; d++) {
      const label = buttonDateLabel({ id: "x", day: "2026-" + month + "-" + String(d).padStart(2, "0"), start_time: "20:30", end_time: null });
      expect(label.length, label).toBeLessThanOrEqual(20);
      expect(label).not.toContain("…");
    }
    const long = { ...bobo, title: "Titre très long ".repeat(30), venue: "Lieu ".repeat(80) };
    const e = engine({ listEvents: async () => [long], getEvent: async () => long }).deps;
    const flows = [
      [...TO_RECAP, { tap: "bk:edit:numbers" }, { tap: "bk:recap" }, { tap: "bk:confirm" }, "abc", "654321", { tap: "bk:check" }],
      ["aide", "x", { tap: "bk:resume" }, "menu"],
    ].map((f) => (f[0] === "bobo" ? [{ tap: "bk:event:ev" }, ...f.slice(1)] : f));
    for (const f of flows) for (const m of (await play(e, ORANGE, f as any)).all) {
      const p = (buildOutgoingPayload(ORANGE, m) as any).interactive;
      if (!p) continue;
      expect(p.body.text.length).toBeLessThanOrEqual(1024);
      for (const b of p.action.buttons ?? []) {
        expect(b.reply.title.length).toBeLessThanOrEqual(20);
        expect(b.reply.title).not.toContain("…");
      }
      for (const s of p.action.sections ?? []) for (const row of s.rows) {
        expect(row.title.length).toBeLessThanOrEqual(24);
        expect((row.description ?? "").length).toBeLessThanOrEqual(72);
      }
    }
    expect((buttonsMessage("x", [{ id: "a", title: "Vérifier mon paiement" }]) as any).buttons[0].title.length).toBeLessThanOrEqual(20);
  });
});
