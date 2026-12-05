// deno-lint-ignore-file no-explicit-any
// deno test supabase/functions/_shared/whatsappTickets_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { runWhatsAppTickets, sendWhatsAppTicketsForPayment } from "./whatsappTickets.ts";

const config = { token: "SECRET-TOKEN", phoneNumberId: "123", templateName: "temba_billets_v1", templateLang: "fr", apiVersion: "v23.0" };

type Rows = Record<string, any>;
/** Minimal chainable Supabase fake: select/eq/maybeSingle, insert, update. Records every call. */
function fakeSupabase(rows: Rows, opts: { orderError?: boolean; claimError?: { code: string }; throwOn?: string } = {}) {
  const log: { op: string; table: string; payload?: any }[] = [];
  const from = (table: string) => {
    if (opts.throwOn === table) throw new Error(`boom ${table}`);
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: () => {
        log.push({ op: "select", table });
        if (table === "orders" && opts.orderError) {
          return Promise.resolve({ data: null, error: { message: 'column orders.whatsapp_opt_in does not exist' } });
        }
        return Promise.resolve({ data: rows[table] ?? null, error: null });
      },
      insert: (payload: any) => {
        log.push({ op: "insert", table, payload });
        return Promise.resolve({ error: opts.claimError ?? null });
      },
      update: (payload: any) => {
        log.push({ op: "update", table, payload });
        return { eq: () => Promise.resolve({ error: null }) };
      },
    };
    return chain;
  };
  return { from, log };
}

const baseRows = (over: Rows = {}): Rows => ({
  payments: { id: "pay1", order_id: "ord1", metadata: {} },
  orders: { id: "ord1", user_id: null, event_id: "ev1", event_date_id: null, status: "COMPLETED", whatsapp_opt_in: true, whatsapp_phone: "70 12 34 56" },
  guest_orders: { name: "Awa Traoré", phone: "+22699999999" },
  ...over,
});

const pkg = {
  pdf: new Uint8Array([37, 80, 68, 70]), filename: "Temba-billets-ORD1.pdf", buyerName: "Awa", eventTitle: "Festival",
  dateText: "samedi 19 décembre 2026", orderRef: "ORD1", ticketsPath: "find-tickets",
};
const loadPackage = () => Promise.resolve(pkg);

function fakeFetch(failSend = false) {
  const calls: { url: string; body?: any }[] = [];
  const fn = (url: string, init?: any) => {
    calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/media")) return Promise.resolve(new Response(JSON.stringify({ id: "media1" }), { status: 200 }));
    if (failSend) return Promise.resolve(new Response(JSON.stringify({ error: { message: "Recipient not on WhatsApp", code: 131026 } }), { status: 400 }));
    return Promise.resolve(new Response(JSON.stringify({ messages: [{ id: "wamid.OK" }] }), { status: 200 }));
  };
  return { fn, calls };
}

Deno.test("no env vars: silent no-op, the database is not even queried", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config: null, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "not_configured" });
  assertEquals(db.log.length, 0);
  assertEquals(f.calls.length, 0);
});

Deno.test("migration not applied yet: no-op, nothing sent", async () => {
  const db = fakeSupabase(baseRows(), { orderError: true });
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "migration_not_applied" });
  assertEquals(f.calls.length, 0);
});

Deno.test("no opt-in or order not completed: nothing sent, nothing logged", async () => {
  for (const [orders, reason] of [
    [{ ...baseRows().orders, whatsapp_opt_in: false }, "no_opt_in"],
    [{ ...baseRows().orders, status: "AWAITING_PAYMENT" }, "order_not_completed"],
  ] as const) {
    const db = fakeSupabase(baseRows({ orders }));
    const f = fakeFetch();
    const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
    assertEquals(out, { status: "skipped", reason });
    assertEquals(f.calls.length, 0);
    assertEquals(db.log.some((l) => l.op === "insert"), false);
  }
});

Deno.test("happy path: claims the order, uploads the PDF, sends the template, records the wamid", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "sent", waMessageId: "wamid.OK" });
  assertEquals(f.calls.map((c) => c.url), ["https://graph.facebook.com/v23.0/123/media", "https://graph.facebook.com/v23.0/123/messages"]);
  assertEquals(f.calls[1].body.to, "22670123456"); // the opted-in number wins over guest_orders.phone
  const claim = db.log.find((l) => l.op === "insert")!;
  assertEquals(claim.table, "whatsapp_messages");
  assertEquals(claim.payload.phone, "+22670123456");
  const done = db.log.filter((l) => l.op === "update").at(-1)!;
  assertEquals(done.payload.status, "accepted");
  assertEquals(done.payload.wa_message_id, "wamid.OK");
});

Deno.test("phone falls back to guest_orders, then profile, then payment metadata", async () => {
  const noChosen = { ...baseRows().orders, whatsapp_phone: null, user_id: "u1" };
  let f = fakeFetch();
  await sendWhatsAppTicketsForPayment(fakeSupabase(baseRows({ orders: noChosen })), "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(f.calls[1].body.to, "22699999999");

  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({ orders: noChosen, guest_orders: null, profiles: { name: "Awa", phone: "+22671000000" } })),
    "pay1", { config, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[1].body.to, "22671000000");

  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({ orders: noChosen, guest_orders: null, profiles: null, payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } } })),
    "pay1", { config, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[1].body.to, "22672000000");
});

Deno.test("no usable phone: nothing sent", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows({ orders: { ...baseRows().orders, whatsapp_phone: "abc" }, guest_orders: { name: "x", phone: "12" } }));
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "no_valid_phone" });
  assertEquals(f.calls.length, 0);
});

Deno.test("already sent for this order (unique claim): no second message", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows(), { claimError: { code: "23505" } });
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "already_handled" });
  assertEquals(f.calls.length, 0);
});

Deno.test("Meta rejects the message: returns failed, records it, never throws, no token leak", async () => {
  const f = fakeFetch(true);
  const db = fakeSupabase(baseRows());
  const out: any = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out.status, "failed");
  assertEquals(String(out.error).includes("SECRET-TOKEN"), false);
  const last = db.log.filter((l) => l.op === "update").at(-1)!;
  assertEquals(last.payload.status, "failed");
  assertEquals(String(last.payload.error).includes("131026"), true);
});

Deno.test("PDF build crash or database crash: failure is contained", async () => {
  const f = fakeFetch();
  const crashing = () => Promise.reject(new Error("pdf exploded"));
  const out: any = await sendWhatsAppTicketsForPayment(fakeSupabase(baseRows()), "pay1", { config, fetchFn: f.fn, loadPackage: crashing });
  assertEquals(out.status, "failed");
  assertEquals(f.calls.length, 0);

  const out2: any = await sendWhatsAppTicketsForPayment(fakeSupabase(baseRows(), { throwOn: "payments" }), "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out2.status, "failed");
});

Deno.test("runWhatsAppTickets never throws and is a no-op without config", async () => {
  const db = fakeSupabase(baseRows(), { throwOn: "payments" });
  await runWhatsAppTickets(db, "pay1", { config: null }); // no-op
  assertEquals(db.log.length, 0);
  await runWhatsAppTickets(db, "pay1", { config, fetchFn: fakeFetch().fn, loadPackage }); // contained failure
});
