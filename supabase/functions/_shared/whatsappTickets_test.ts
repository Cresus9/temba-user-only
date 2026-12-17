// deno-lint-ignore-file no-explicit-any
// deno test supabase/functions/_shared/whatsappTickets_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { runWhatsAppTickets, sendWhatsAppTicketsForPayment } from "./whatsappTickets.ts";

const config = { token: "SECRET-TOKEN", phoneNumberId: "123", templateName: "temba_billets_v1", templateLang: "fr", apiVersion: "v23.0" };
/** Tests run with sending fully enabled unless they test the kill switch. */
const gate = { enabled: true, allowlist: [] as string[] };

type Rows = Record<string, any>;
/** Minimal chainable Supabase fake: select/eq/maybeSingle, insert, update. Records every call. */
function fakeSupabase(rows: Rows, opts: { orderError?: boolean; claimError?: { code: string }; throwOn?: string; auth?: any } = {}) {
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
  return { from, log, auth: opts.auth };
}

const baseRows = (over: Rows = {}): Rows => ({
  payments: { id: "pay1", order_id: "ord1", metadata: {} },
  orders: { id: "ord1", user_id: null, event_id: "ev1", event_date_id: null, status: "COMPLETED", whatsapp_opt_in: true, whatsapp_phone: "70 12 34 56" },
  guest_orders: { name: "Awa Traoré", phone: "+22699999999" },
  ...over,
});

const pkg = {
  buyerName: "Awa", eventTitle: "Festival",
  dateText: "samedi 19 décembre 2026", orderRef: "ORD1", ticketsPath: "t/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde",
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
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "migration_not_applied" });
  assertEquals(f.calls.length, 0);
});

Deno.test("paid order without opt-in still sends on the order number", async () => {
  const db = fakeSupabase(baseRows({ orders: { ...baseRows().orders, whatsapp_opt_in: false } }));
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "sent", waMessageId: "wamid.OK" });
  assertEquals(f.calls[0].body.to, "22670123456");
});

Deno.test("order not completed: nothing sent, nothing logged", async () => {
  const db = fakeSupabase(baseRows({ orders: { ...baseRows().orders, status: "AWAITING_PAYMENT" } }));
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "order_not_completed" });
  assertEquals(f.calls.length, 0);
  assertEquals(db.log.some((l) => l.op === "insert"), false);
});

Deno.test("happy path: claims the order, sends the template with the ticket link, records the wamid", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "sent", waMessageId: "wamid.OK" });
  assertEquals(f.calls.map((c) => c.url), ["https://graph.facebook.com/v23.0/123/messages"]);
  assertEquals(f.calls[0].body.to, "22670123456"); // the opted-in number wins over guest_orders.phone
  assertEquals(f.calls[0].body.template.components[1].parameters[0].text, pkg.ticketsPath);
  const claim = db.log.find((l) => l.op === "insert")!;
  assertEquals(claim.table, "whatsapp_messages");
  assertEquals(claim.payload.phone, "+22670123456");
  const done = db.log.filter((l) => l.op === "update").at(-1)!;
  assertEquals(done.payload.status, "accepted");
  assertEquals(done.payload.wa_message_id, "wamid.OK");
});

Deno.test("paid phone priority for a phone-only buyer — opt-in not required", async () => {
  const appOrder = { ...baseRows().orders, whatsapp_opt_in: false, whatsapp_phone: null, user_id: "u1" };

  // Payment phone beats profile, account email and guest (mobile money / app orders).
  let f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: appOrder,
      profiles: { name: "Awa", phone: "+22671000000", email: "22673000000@temba.temp" },
      payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[0].body.to, "22672000000");

  // Nested payer phone when metadata.phone is absent.
  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: { ...appOrder, user_id: null },
      guest_orders: null,
      payments: { id: "pay1", order_id: "ord1", metadata: { payer: { accountDetails: { phoneNumber: "22674000000" } } } },
    })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[0].body.to, "22674000000");

  // Profile phone when the payment has none.
  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: appOrder,
      guest_orders: null,
      profiles: { name: "Awa", phone: "+22671000000", email: "22673000000@temba.temp" },
      payments: { id: "pay1", order_id: "ord1", metadata: {} },
    })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[0].body.to, "22671000000");

  // Digits from profiles.email `<digits>@temba.temp`.
  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: appOrder,
      guest_orders: null,
      profiles: { name: "Awa", phone: null, email: "22673000000@temba.temp" },
      payments: { id: "pay1", order_id: "ord1", metadata: {} },
    })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[0].body.to, "22673000000");

  // A @temba.temp guest address is not a phone and not an inbox.
  f = fakeFetch();
  const placeholderOnly = await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: { ...appOrder, user_id: null, whatsapp_phone: null, guest_email: "22676000000@temba.temp" },
      guest_orders: null,
      payments: { id: "pay1", order_id: "ord1", metadata: {} },
    })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(placeholderOnly, { status: "skipped", reason: "no_valid_phone" });
  assertEquals(f.calls.length, 0);

  // Auth login `<digits>@temba.temp` when the profile has no phone and no real inbox.
  f = fakeFetch();
  const authDb = fakeSupabase(baseRows({
    orders: appOrder,
    guest_orders: null,
    profiles: { name: "Awa", phone: null, email: null },
    payments: { id: "pay1", order_id: "ord1", metadata: {} },
  }), {
    auth: { admin: { getUserById: () => Promise.resolve({ data: { user: { email: "22675000000@temba.temp" } }, error: null }) } },
  });
  await sendWhatsAppTicketsForPayment(authDb, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(f.calls[0].body.to, "22675000000");

  // A real profile inbox is e-mail only, even if auth lookup would throw and a guest phone exists.
  f = fakeFetch();
  const realInbox = await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({
      orders: appOrder,
      profiles: { name: "Awa", phone: "+22671000000", email: "buyer@gmail.com" },
      payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    }), {
      auth: { admin: { getUserById: () => { throw new Error("auth down"); } } },
    }),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(realInbox, { status: "skipped", reason: "email_channel" });
  assertEquals(f.calls.length, 0);

  // Guest phone alone, no account.
  f = fakeFetch();
  await sendWhatsAppTicketsForPayment(
    fakeSupabase(baseRows({ orders: { ...appOrder, user_id: null }, payments: { id: "pay1", order_id: "ord1", metadata: {} } })),
    "pay1", { config, gate, fetchFn: f.fn, loadPackage },
  );
  assertEquals(f.calls[0].body.to, "22699999999");
});

Deno.test("guest with a real email: no WhatsApp", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows({
    guest_orders: { name: "Awa", phone: "+22699999999", email: "invite@example.com" },
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
  }));
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "email_channel" });
  assertEquals(f.calls.length, 0);
  assertEquals(db.log.some((l) => l.op === "insert"), false);
});

Deno.test("ticket email already sent: a later call does not send WhatsApp", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000", ticket_email_sent_at: "2026-12-01T00:00:00Z" } },
  }));
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "email_already_sent" });
  assertEquals(f.calls.length, 0);
  assertEquals(db.log.some((l) => l.op === "insert"), false);
});

Deno.test("no usable phone: nothing sent", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows({ orders: { ...baseRows().orders, whatsapp_phone: "abc" }, guest_orders: { name: "x", phone: "12" } }));
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "no_valid_phone" });
  assertEquals(f.calls.length, 0);
});

Deno.test("already sent for this order (unique claim): no second message", async () => {
  const f = fakeFetch();
  const db = fakeSupabase(baseRows(), { claimError: { code: "23505" } });
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "already_handled" });
  assertEquals(f.calls.length, 0);
});

Deno.test("Meta rejects the message: returns failed, records it, never throws, no token leak", async () => {
  const f = fakeFetch(true);
  const db = fakeSupabase(baseRows());
  const out: any = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out.status, "failed");
  assertEquals(String(out.error).includes("SECRET-TOKEN"), false);
  const last = db.log.filter((l) => l.op === "update").at(-1)!;
  assertEquals(last.payload.status, "failed");
  assertEquals(String(last.payload.error).includes("131026"), true);
});

Deno.test("package build crash or database crash: failure is contained", async () => {
  const f = fakeFetch();
  const crashing = () => Promise.reject(new Error("package exploded"));
  const out: any = await sendWhatsAppTicketsForPayment(fakeSupabase(baseRows()), "pay1", { config, gate, fetchFn: f.fn, loadPackage: crashing });
  assertEquals(out.status, "failed");
  assertEquals(f.calls.length, 0);

  const out2: any = await sendWhatsAppTicketsForPayment(fakeSupabase(baseRows(), { throwOn: "payments" }), "pay1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out2.status, "failed");
});

Deno.test("runWhatsAppTickets never throws and is a no-op without config", async () => {
  const db = fakeSupabase(baseRows(), { throwOn: "payments" });
  await runWhatsAppTickets(db, "pay1", { config: null }); // no-op
  assertEquals(db.log.length, 0);
  await runWhatsAppTickets(db, "pay1", { config, gate, fetchFn: fakeFetch().fn, loadPackage }); // contained failure
});

Deno.test("kill switch off with an empty allowlist: nothing read, nothing written, nothing sent", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate: { enabled: false, allowlist: [] }, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "send_disabled" });
  assertEquals(db.log.length, 0);
  assertEquals(f.calls.length, 0);
});

Deno.test("kill switch with an allowlist: a buyer not on it gets nothing and no row is claimed", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate: { enabled: false, allowlist: ["+22671000000"] }, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "send_disabled" });
  assertEquals(db.log.some((l) => l.op === "insert"), false);
  assertEquals(f.calls.length, 0);
});

Deno.test("kill switch with an allowlist: the listed test number is sent", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, gate: { enabled: false, allowlist: ["+22670123456"] }, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "sent", waMessageId: "wamid.OK" });
  assertEquals(f.calls.length, 1);
});

Deno.test("env default: with no WHATSAPP_SEND_ENABLED / WHATSAPP_TEST_ALLOWLIST nothing is sent", async () => {
  const db = fakeSupabase(baseRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForPayment(db, "pay1", { config, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "send_disabled" });
  assertEquals(db.log.length, 0);
});

// ── Free-ticket claims (sendWhatsAppTicketsForOrder): no payment row ──
const freeRows = (over: Rows = {}): Rows => ({
  orders: { id: "free1", user_id: null, event_id: "ev1", event_date_id: null, status: "COMPLETED", whatsapp_opt_in: true, whatsapp_phone: "+22670123456" },
  guest_orders: { name: "Invité Zone 1", phone: "+22670123456" },
  ...over,
});

Deno.test("free claim with phone: sends the ticket template, logs the row with no payment", async () => {
  const { sendWhatsAppTicketsForOrder } = await import("./whatsappTickets.ts");
  const db = fakeSupabase(freeRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForOrder(db, "free1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "sent", waMessageId: "wamid.OK" });
  assertEquals(f.calls[0].body.to, "22670123456");
  assertEquals(f.calls[0].body.template.name, "temba_billets_v1");
  assertEquals(db.log.some((l) => l.table === "payments"), false);
  const claim = db.log.find((l) => l.op === "insert")!;
  assertEquals(claim.payload.payment_id, null);
  assertEquals(claim.payload.order_id, "free1");
});

Deno.test("free claim without opt-in (e-mail-only claim): nothing sent", async () => {
  const { sendWhatsAppTicketsForOrder } = await import("./whatsappTickets.ts");
  const db = fakeSupabase(freeRows({ orders: { ...freeRows().orders, whatsapp_opt_in: false, whatsapp_phone: null } }));
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForOrder(db, "free1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "no_opt_in" });
  assertEquals(f.calls.length, 0);
});

Deno.test("free claim already sent manually (unique order row): no duplicate", async () => {
  const { sendWhatsAppTicketsForOrder } = await import("./whatsappTickets.ts");
  const db = fakeSupabase(freeRows(), { claimError: { code: "23505" } });
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForOrder(db, "free1", { config, gate, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "already_handled" });
  assertEquals(f.calls.length, 0);
});

Deno.test("free claim with kill switch off: nothing sent", async () => {
  const { sendWhatsAppTicketsForOrder, runWhatsAppTicketsForOrder } = await import("./whatsappTickets.ts");
  const db = fakeSupabase(freeRows());
  const f = fakeFetch();
  const out = await sendWhatsAppTicketsForOrder(db, "free1", { config, gate: { enabled: false, allowlist: [] }, fetchFn: f.fn, loadPackage });
  assertEquals(out, { status: "skipped", reason: "send_disabled" });
  assertEquals(db.log.length, 0);
  await runWhatsAppTicketsForOrder(fakeSupabase(freeRows(), { throwOn: "orders" }), "free1", { config, gate, fetchFn: f.fn, loadPackage });
});
