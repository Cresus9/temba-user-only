// deno-lint-ignore-file no-explicit-any
// deno test --node-modules-dir=none supabase/functions/admin-whatsapp/handler_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { type AdminDeps, errorCodeOf, handleAdminWhatsApp, summarize } from "./handler.ts";

const ADMIN_EVENT = "dcb5a05e-3542-47f5-931a-24bf526260be";
const OTHER_EVENT = "11111111-2222-4333-8444-555555555555";
const ORDER_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORDER_B = "aaaaaaaa-0000-4000-8000-000000000002";
const ORDER_C = "aaaaaaaa-0000-4000-8000-000000000003";
const MSG_FAILED = "bbbbbbbb-0000-4000-8000-000000000001";
const MSG_READ = "bbbbbbbb-0000-4000-8000-000000000002";
const MSG_PROMO = "bbbbbbbb-0000-4000-8000-000000000003";
const MSG_PENDING_ORDER = "bbbbbbbb-0000-4000-8000-000000000004";
const CONTACT_IN = "cccccccc-0000-4000-8000-000000000001";
const CONTACT_OUT = "cccccccc-0000-4000-8000-000000000002";

/** Tiny in-memory PostgREST stand-in: records every update so tests can check what was written. */
function fakeDb(tables: Record<string, any[]>, failUpdate?: (table: string, patch: any) => boolean) {
  const updates: { table: string; patch: any }[] = [];
  const from = (table: string) => {
    const rows = (tables[table] ||= []);
    const filters: ((r: any) => boolean)[] = [];
    let patch: any = null;
    let lim = Infinity;
    let off = 0;
    let sortCol: string | null = null;
    let asc = true;
    const run = () => {
      let hit = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) { hit.forEach((r) => Object.assign(r, patch)); updates.push({ table, patch }); }
      if (sortCol) { const c = sortCol; hit = [...hit].sort((a, b) => (String(a[c] ?? "") < String(b[c] ?? "") ? -1 : 1) * (asc ? 1 : -1)); }
      return { data: hit.slice(off, off + lim).map((r) => ({ ...r })), error: null };
    };
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), chain),
      in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), chain),
      is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), chain),
      not: (c: string, _op: string, v: any) => (filters.push((r) => (r[c] ?? null) !== v), chain),
      gte: (c: string, v: any) => (filters.push((r) => String(r[c]) >= String(v)), chain),
      lt: (c: string, v: any) => (filters.push((r) => String(r[c]) < String(v)), chain),
      order: (c: string, o?: any) => { if (!sortCol) { sortCol = c; asc = o?.ascending !== false; } return chain; },
      limit: (n: number) => ((lim = n), chain),
      range: (a: number, b: number) => ((off = a), (lim = b - a + 1), chain),
      maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
      update: (p: any) => { if (failUpdate && failUpdate(table, p)) { const bad: any = { eq: () => bad, is: () => bad, select: () => Promise.resolve({ data: null, error: { message: "boom" } }), then: (res: any, rej: any) => Promise.resolve({ data: null, error: { message: "boom" } }).then(res, rej) }; return bad; } patch = p; return chain; },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return chain;
  };
  return { db: { from }, updates, tables };
}

function seed() {
  return {
    whatsapp_messages: [
      { id: MSG_FAILED, kind: "ticket", order_id: ORDER_A, phone: "+22670678673", status: "failed", error: "131026 · Message undeliverable", created_at: "2026-12-16T05:58:00Z", updated_at: "2026-12-16T05:59:00Z", template_name: "temba_billets_v1", wa_message_id: "wamid.old" },
      { id: MSG_READ, kind: "ticket", order_id: ORDER_B, phone: "+22674750815", status: "read", created_at: "2026-12-16T05:36:00Z", updated_at: "2026-12-16T05:40:00Z", sent_at: "2026-12-16T05:36:00Z", delivered_at: "2026-12-16T05:37:00Z", read_at: "2026-12-16T05:38:00Z" },
      { id: MSG_PROMO, kind: "promo", order_id: null, campaign: "event:" + ADMIN_EVENT, event_id: ADMIN_EVENT, contact_id: CONTACT_IN, phone: "+22674750815", status: "delivered", created_at: "2026-12-15T05:59:00Z", updated_at: "2026-12-15T06:00:00Z", sent_at: "2026-12-15T05:59:00Z" },
      { id: MSG_PENDING_ORDER, kind: "ticket", order_id: ORDER_C, phone: "+22670000001", status: "sent", created_at: "2026-12-14T10:00:00Z", updated_at: "2026-12-14T10:00:00Z" },
    ],
    orders: [
      { id: ORDER_A, user_id: null, event_id: ADMIN_EVENT, event_date_id: null, status: "COMPLETED", whatsapp_phone: "+22670678673" },
      { id: ORDER_B, user_id: "u-1", event_id: ADMIN_EVENT, event_date_id: null, status: "COMPLETED", whatsapp_phone: "+22674750815" },
      { id: ORDER_C, user_id: null, event_id: OTHER_EVENT, event_date_id: null, status: "CANCELLED", whatsapp_phone: null },
    ],
    guest_orders: [{ order_id: ORDER_A, name: "Tapsoba Lionel" }, { order_id: ORDER_C, name: "Invité" }],
    profiles: [{ user_id: "u-1", name: "Awa Ouédraogo" }, { user_id: "u-2", name: "Moussa Kaboré" }],
    events: [
      { id: ADMIN_EVENT, title: "Festival de la Zone 1", date: "2026-12-19", city: "Ouagadougou", country_code: "BF", slug: "fz1", status: "PUBLISHED" },
      { id: OTHER_EVENT, title: "Concert passé", date: "2026-11-01", city: "Bobo-Dioulasso", country_code: "BF", slug: "old", status: "PUBLISHED" },
      { id: "draft-1", title: "Brouillon", date: "2027-01-10", country_code: "BF", status: "DRAFT" },
    ],
    whatsapp_marketing_contacts: [
      { id: CONTACT_IN, phone: "+22674750815", country: "BF", user_id: "u-2", order_id: null, source: "internal_test", opted_in_at: "2026-12-16T05:50:00Z", opted_out_at: null, created_at: "2026-12-16T05:50:00Z" },
      { id: CONTACT_OUT, phone: "+22670111111", country: "BF", user_id: null, order_id: null, source: "checkout", opted_in_at: "2026-12-10T05:50:00Z", opted_out_at: "2026-12-12T05:50:00Z", opt_out_reason: "STOP", created_at: "2026-12-10T05:50:00Z" },
    ],
  } as Record<string, any[]>;
}

function deps(tables = seed(), over: Partial<AdminDeps> = {}, failUpdate?: (table: string, patch: any) => boolean) {
  const fake = fakeDb(tables, failUpdate);
  const sent: any[] = [];
  const d: AdminDeps = {
    db: fake.db,
    gate: { enabled: true, allowlist: [] },
    ticketConfig: { token: "t", phoneNumberId: "1510996955431388", templateName: "temba_billets_v1", templateLang: "fr", apiVersion: "v23.0" },
    sendTicket: (_c, input) => { sent.push(input); return Promise.resolve("wamid.new" + sent.length); },
    loadPackage: () => Promise.resolve({ buyerName: "Tapsoba", eventTitle: "Festival de la Zone 1", dateText: "samedi 19 décembre 2026", orderRef: "AAAAAAAA", ticketsPath: "t/tok" }),
    now: () => "2026-12-16T07:00:00.000Z",
    today: "2026-12-16",
    ...over,
  };
  return { d, sent, fake };
}

Deno.test("summary: sent counts everything that reached Meta, delivered includes read", () => {
  assertEquals(summarize([{ status: "read" }, { status: "delivered" }, { status: "sent" }, { status: "accepted" }, { status: "failed" }, { status: "queued" }]),
    { total: 6, sent: 4, delivered: 2, read: 1, failed: 1, pending: 1 });
});

Deno.test("errorCodeOf reads both stored error formats", () => {
  assertEquals(errorCodeOf("131026 · Message undeliverable"), 131026);
  assertEquals(errorCodeOf("send: HTTP 400 · code 131047 · Re-engagement message"), 131047);
  assertEquals(errorCodeOf("no tickets to send"), null);
  assertEquals(errorCodeOf(null), null);
});

Deno.test("messages: names, events, summary and event options", async () => {
  const { d } = deps();
  const r = await handleAdminWhatsApp({ action: "messages" }, d);
  assertEquals(r.status, 200);
  const rows = r.body.rows as any[];
  assertEquals(rows.length, 4);
  const failed = rows.find((m) => m.id === MSG_FAILED);
  assertEquals(failed.buyer_name, "Tapsoba Lionel");
  assertEquals(failed.event_title, "Festival de la Zone 1");
  assertEquals(failed.error_code, 131026);
  assertEquals(failed.can_resend, true);
  // Guest placeholder name is hidden, cancelled order cannot be resent.
  const pending = rows.find((m) => m.id === MSG_PENDING_ORDER);
  assertEquals(pending.buyer_name, null);
  assertEquals(pending.can_resend, false);
  // Promo row: name through the contact's profile, never resendable.
  const promo = rows.find((m) => m.id === MSG_PROMO);
  assertEquals(promo.buyer_name, "Moussa Kaboré");
  assertEquals(promo.can_resend, false);
  assertEquals(r.body.summary, { total: 4, sent: 3, delivered: 2, read: 1, failed: 1, pending: 0 });
  assertEquals((r.body.event_options as any[]).map((e) => e.id), [ADMIN_EVENT, OTHER_EVENT]);
});

Deno.test("messages: filters by kind, status, event, date and search", async () => {
  const { d } = deps();
  const ids = async (input: any) => ((await handleAdminWhatsApp({ action: "messages", ...input }, d)).body.rows as any[]).map((m) => m.id).sort();
  assertEquals(await ids({ kind: "promo" }), [MSG_PROMO]);
  assertEquals(await ids({ status: "failed" }), [MSG_FAILED]);
  assertEquals(await ids({ status: "undelivered" }), [MSG_PENDING_ORDER]);
  assertEquals(await ids({ event_id: OTHER_EVENT }), [MSG_PENDING_ORDER]);
  assertEquals(await ids({ from: "2026-12-16", to: "2026-12-16" }), [MSG_FAILED, MSG_READ].sort());
  assertEquals(await ids({ q: "lionel" }), [MSG_FAILED]);
  assertEquals(await ids({ q: "ouedraogo" }), [MSG_READ]); // accents ignored
  assertEquals(await ids({ q: "74 75 08" }), [MSG_PROMO, MSG_READ].sort());
  const paged = await handleAdminWhatsApp({ action: "messages", page: 2, page_size: 5 }, d);
  assertEquals((paged.body.rows as any[]).length, 0);
  assertEquals(paged.body.total, 4);
});

Deno.test("resend: failed ticket goes out again to the same number and the row is reset", async () => {
  const tables = seed();
  const { d, sent } = deps(tables);
  const r = await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d);
  assertEquals(r.status, 200);
  assertEquals(r.body.phone_changed, false);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].to, "22670678673");
  assertEquals(sent[0].ticketsPath, "t/tok");
  const row = tables.whatsapp_messages.find((m) => m.id === MSG_FAILED);
  assertEquals([row.status, row.wa_message_id, row.error, row.failed_at], ["accepted", "wamid.new1", null, null]);
  assertEquals(tables.orders.find((o) => o.id === ORDER_A).whatsapp_phone, "+22670678673");
});

Deno.test("resend: corrected number is used, recorded on the row and on orders.whatsapp_phone", async () => {
  const tables = seed();
  const { d, sent } = deps(tables);
  const r = await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED, phone: "07 42 43 29" }, d);
  assertEquals(r.status, 200);
  assertEquals(r.body.phone_changed, true);
  assertEquals(r.body.order_phone_updated, true);
  assertEquals(sent[0].to, "22607424329");
  assertEquals(tables.whatsapp_messages.find((m) => m.id === MSG_FAILED).phone, "+22607424329");
  assertEquals(tables.orders.find((o) => o.id === ORDER_A).whatsapp_phone, "+22607424329");
});

Deno.test("resend: refusals (delivered, promo, cancelled order, bad phone, kill switch, not configured)", async () => {
  const { d, sent } = deps();
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_READ }, d)).body.error, "already_delivered");
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_PROMO }, d)).body.error, "not_a_ticket_message");
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_PENDING_ORDER }, d)).body.error, "order_not_completed");
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED, phone: "12" }, d)).body.error, "invalid_phone");
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: "nope" }, d)).body.error, "message_id_required");
  const gated = deps(seed(), { gate: { enabled: false, allowlist: ["+22674750815"] } });
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, gated.d)).body.error, "send_disabled");
  const off = deps(seed(), { ticketConfig: null });
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, off.d)).body.error, "not_configured");
  assertEquals(sent.length + gated.sent.length + off.sent.length, 0);
});

Deno.test("resend: a delivered message can go to a different number", async () => {
  const tables = seed();
  const { d, sent } = deps(tables);
  const r = await handleAdminWhatsApp({ action: "resend", message_id: MSG_READ, phone: "+22670000009" }, d);
  assertEquals(r.status, 200);
  assertEquals(sent.length, 1);
  const row = tables.whatsapp_messages.find((m) => m.id === MSG_READ);
  assertEquals([row.status, row.delivered_at, row.read_at], ["accepted", null, null]);
});

Deno.test("resend: Meta failure is recorded on the row with the attempted number", async () => {
  const tables = seed();
  const { d } = deps(tables, { sendTicket: () => Promise.reject(new Error("send: HTTP 400 · code 131026 · undeliverable")) });
  const r = await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED, phone: "+22607424329" }, d);
  assertEquals(r.status, 502);
  assertEquals(r.body.error_code, 131026);
  const row = tables.whatsapp_messages.find((m) => m.id === MSG_FAILED);
  assertEquals([row.status, row.phone, row.failed_at], ["failed", "+22607424329", "2026-12-16T07:00:00.000Z"]);
  // The order keeps its number when the new one failed.
  assertEquals(tables.orders.find((o) => o.id === ORDER_A).whatsapp_phone, "+22670678673");
});

Deno.test("resend: a row changed since it was read is not sent twice", async () => {
  const tables = seed();
  let sends = 0;
  const { d } = deps(tables, {
    sendTicket: () => { sends++; return Promise.resolve("wamid.x" + sends); },
    loadPackage: () => Promise.resolve({ buyerName: "", eventTitle: "E", dateText: "d", orderRef: "R", ticketsPath: "t/x" }),
  });
  const [a, b] = await Promise.all([
    handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d),
    handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d),
  ]);
  assertEquals([a.status, b.status].sort(), [200, 409]);
  assertEquals(sends, 1);
});

Deno.test("resend: a fresh queued row is being sent elsewhere (busy); a stale one can be resent", async () => {
  const tables = seed();
  const row = tables.whatsapp_messages.find((m) => m.id === MSG_FAILED);
  row.status = "queued";
  row.updated_at = "2026-12-16T06:55:00.000Z"; // 5 min before now()
  const { d, sent } = deps(tables);
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d)).body.error, "busy");
  assertEquals(sent.length, 0);
  row.updated_at = "2026-12-16T06:40:00.000Z"; // 20 min before now()
  assertEquals((await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d)).status, 200);
  assertEquals(sent.length, 1);
});

Deno.test("resend: the claim drops the old wamid, so a late receipt for the old attempt cannot match", async () => {
  const tables = seed();
  const { d } = deps(tables, { sendTicket: () => Promise.reject(new Error("send: HTTP 400 · code 131026 · undeliverable")) });
  await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d);
  assertEquals(tables.whatsapp_messages.find((m) => m.id === MSG_FAILED).wa_message_id, null);
});

Deno.test("resend: Meta accepted but the log write failed -> ok with log_saved false", async () => {
  const tables = seed();
  const { d, sent } = deps(tables, {}, (table, patch) => table === "whatsapp_messages" && patch.status === "accepted");
  const r = await handleAdminWhatsApp({ action: "resend", message_id: MSG_FAILED }, d);
  assertEquals(r.status, 200);
  assertEquals(r.body.log_saved, false);
  assertEquals(sent.length, 1);
});

Deno.test("campaigns: grouped with event title and counts", async () => {
  const { d } = deps();
  const r = await handleAdminWhatsApp({ action: "campaigns" }, d);
  const list = r.body.campaigns as any[];
  assertEquals(list.length, 1);
  assertEquals([list[0].event_title, list[0].sent, list[0].delivered, list[0].failed], ["Festival de la Zone 1", 1, 1, 0]);
});

Deno.test("campaign_events: only upcoming published events, with the opted-in audience of their country", async () => {
  const { d } = deps();
  const r = await handleAdminWhatsApp({ action: "campaign_events" }, d);
  const list = r.body.events as any[];
  assertEquals(list.map((e) => e.id), [ADMIN_EVENT]);
  assertEquals(list[0].audience, 1);
});

Deno.test("contacts: counts, state filter, search and names", async () => {
  const { d } = deps();
  const all = await handleAdminWhatsApp({ action: "contacts" }, d);
  assertEquals(all.body.counts, { total: 2, opted_in: 1, opted_out: 1 });
  const out = await handleAdminWhatsApp({ action: "contacts", state: "out" }, d);
  assertEquals((out.body.rows as any[]).map((c) => c.id), [CONTACT_OUT]);
  const named = await handleAdminWhatsApp({ action: "contacts", q: "kabore" }, d);
  assertEquals((named.body.rows as any[]).map((c) => c.name), ["Moussa Kaboré"]);
});

Deno.test("contacts: opt-out, and opt-in again only with confirm", async () => {
  const tables = seed();
  const { d } = deps(tables);
  const o = await handleAdminWhatsApp({ action: "contact_opt_out", contact_id: CONTACT_IN, reason: "demande par téléphone" }, d);
  assertEquals(o.status, 200);
  const c = tables.whatsapp_marketing_contacts.find((x) => x.id === CONTACT_IN);
  assertEquals([c.opted_out_at, c.opt_out_reason], ["2026-12-16T07:00:00.000Z", "admin: demande par téléphone"]);
  assertEquals((await handleAdminWhatsApp({ action: "contact_opt_out", contact_id: CONTACT_IN }, d)).status, 409);
  assertEquals((await handleAdminWhatsApp({ action: "contact_opt_in", contact_id: CONTACT_IN }, d)).body.error, "confirm_required");
  const i = await handleAdminWhatsApp({ action: "contact_opt_in", contact_id: CONTACT_IN, confirm: true }, d);
  assertEquals(i.status, 200);
  assertEquals([c.opted_out_at, c.opt_out_reason, c.opted_in_at], [null, null, "2026-12-16T07:00:00.000Z"]);
  assertEquals((await handleAdminWhatsApp({ action: "contact_opt_in", contact_id: CONTACT_IN, confirm: true }, d)).status, 409);
});

Deno.test("unknown action is refused", async () => {
  const { d } = deps();
  assertEquals((await handleAdminWhatsApp({ action: "drop_table" }, d)).status, 400);
  assertEquals((await handleAdminWhatsApp(null, d)).status, 400);
});
