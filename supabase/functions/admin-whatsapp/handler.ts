// deno-lint-ignore-file no-explicit-any
/**
 * Core of admin-whatsapp (the WhatsApp page of the admin portal), every outside call injected so it is
 * unit-tested. whatsapp_messages and whatsapp_marketing_contacts are service-role only (RLS on, no
 * policies): this function reads them for a caller already checked as ADMIN.
 *
 * Actions (POST { action, ... }):
 *   messages         list + summary counts. Filters: kind, status, event_id, from, to (YYYY-MM-DD), q, page, page_size
 *   campaigns        promo history grouped by campaign with per-status counts
 *   campaign_events  upcoming PUBLISHED events a promo can target, with the opted-in audience of their country
 *   contacts         marketing contacts. Filters: state (in | out | all), q, page, page_size
 *   resend           { message_id, phone? } resend one ticket message (failed or not delivered), optionally to a
 *                    corrected number (then orders.whatsapp_phone is updated too)
 *   contact_opt_out  { contact_id, reason? }
 *   contact_opt_in   { contact_id, confirm: true } only when the person asked to receive promos again
 * Promo sending itself stays in send-whatsapp-promo (the page calls it directly).
 */
import { gateAllows, type SendGate, type TicketTemplateInput, type WhatsAppConfig } from "../_shared/whatsappCloud.ts";
import { maskE164, normalizeE164, toWaId } from "../_shared/whatsappPhone.ts";
import type { TicketPackage } from "../_shared/whatsappTicketData.ts";

export type AdminDeps = {
  db: any; // service-role supabase client
  gate: SendGate;
  ticketConfig: WhatsAppConfig | null;
  sendTicket: (config: WhatsAppConfig, input: TicketTemplateInput) => Promise<string>;
  loadPackage: (
    db: any,
    order: { id: string; user_id?: string | null; event_id: string; event_date_id?: string | null },
    names: { guestName?: string | null; profileName?: string | null },
  ) => Promise<TicketPackage | null>;
  now?: () => string; // ISO, for tests
  today?: string; // YYYY-MM-DD, for tests
};

export type AdminResult = { status: number; body: Record<string, unknown> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 1000;
export const MAX_ROWS = 5000; // messages read per list call (newest first)
const CHUNK = 150; // ids per .in() query
const KINDS = ["ticket", "promo"];
const STATUSES = ["queued", "accepted", "sent", "delivered", "read", "failed"];
export const RESENDABLE = ["failed", "queued", "accepted", "sent"];
/** A "queued" row younger than this is being sent right now (checkout sender or another resend): hands off. */
export const STALE_QUEUED_MS = 10 * 60 * 1000;
/** updated_at of a resend that went out but could not be logged: keeps the row "queued" and never stale. */
export const LOG_UNSAVED_AT = "2999-01-01T00:00:00.000Z";

const ok = (body: Record<string, unknown>, status = 200): AdminResult => ({ status, body });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): AdminResult => ({ status, body: { error, ...extra } });

async function readAll(build: () => any, cap = Infinity): Promise<{ rows: any[]; error: unknown; truncated: boolean }> {
  const rows: any[] = [];
  for (let from = 0; from < cap; from += PAGE) {
    const { data, error } = await build().range(from, Math.min(from + PAGE, cap) - 1);
    if (error) return { rows, error, truncated: false };
    rows.push(...(data || []));
    if (!data || data.length < Math.min(PAGE, cap - from)) return { rows, error: null, truncated: false };
  }
  return { rows, error: null, truncated: rows.length >= cap };
}

async function readIn(db: any, table: string, cols: string, column: string, ids: string[]): Promise<any[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out: any[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const { data } = await db.from(table).select(cols).in(column, unique.slice(i, i + CHUNK));
    out.push(...(data || []));
  }
  return out;
}

function pageArgs(input: any) {
  const pageSize = Math.max(5, Math.min(100, Math.floor(Number(input.page_size ?? 25)) || 25));
  const page = Math.max(1, Math.floor(Number(input.page ?? 1)) || 1);
  return { page, pageSize, from: (page - 1) * pageSize };
}

function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const fold = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Meta error code inside our stored error text ("131026 · Message undeliverable" or "send: HTTP 400 · code 131026 · ..."). */
export function errorCodeOf(error: unknown): number | null {
  const text = String(error ?? "");
  const m = text.match(/code (\d{2,6})/) || text.match(/^(\d{3,6})\b/);
  return m ? Number(m[1]) : null;
}

export type Summary = { total: number; sent: number; delivered: number; read: number; failed: number; pending: number };

/** sent = reached Meta (accepted or better), delivered includes read. */
export function summarize(rows: { status: string }[]): Summary {
  const s: Summary = { total: rows.length, sent: 0, delivered: 0, read: 0, failed: 0, pending: 0 };
  for (const r of rows) {
    if (r.status === "failed") s.failed++;
    else if (r.status === "queued") s.pending++;
    else {
      s.sent++;
      if (r.status === "delivered" || r.status === "read") s.delivered++;
      if (r.status === "read") s.read++;
    }
  }
  return s;
}

/** Buyer name, event and order for message rows (tickets via orders, promos via the contact). */
async function enrichMessages(db: any, rows: any[]) {
  const orders = await readIn(db, "orders", "id, user_id, event_id, status, whatsapp_phone", "id", rows.map((r) => r.order_id));
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const guests = await readIn(db, "guest_orders", "order_id, name", "order_id", orders.map((o) => o.id));
  const guestName = new Map(guests.map((g) => [g.order_id, g.name]));
  const contacts = await readIn(db, "whatsapp_marketing_contacts", "id, user_id", "id", rows.map((r) => r.contact_id));
  const contactUser = new Map(contacts.map((c) => [c.id, c.user_id]));
  const userIds = [...orders.map((o) => o.user_id), ...contacts.map((c) => c.user_id)];
  const profiles = await readIn(db, "profiles", "user_id, name", "user_id", userIds);
  const profileName = new Map(profiles.map((p) => [p.user_id, p.name]));
  const eventIds = rows.map((r) => r.event_id || orderById.get(r.order_id)?.event_id);
  const events = await readIn(db, "events", "id, title, date", "id", eventIds);
  const eventById = new Map(events.map((e) => [e.id, e]));
  return rows.map((r) => {
    const order = r.order_id ? orderById.get(r.order_id) : null;
    const userId = order?.user_id || (r.contact_id ? contactUser.get(r.contact_id) : null);
    const guest = order ? guestName.get(order.id) : null;
    const name = (guest && !/^(invit[eé]|guest)$/i.test(String(guest).trim()) ? guest : null) || (userId ? profileName.get(userId) : null) || null;
    const eventId = r.event_id || order?.event_id || null;
    const ev = eventId ? eventById.get(eventId) : null;
    return {
      id: r.id,
      kind: r.kind || "ticket",
      status: r.status,
      phone: r.phone,
      buyer_name: name,
      event_id: eventId,
      event_title: ev?.title ?? null,
      event_date: ev?.date ?? null,
      order_id: r.order_id,
      order_phone: order?.whatsapp_phone ?? null,
      campaign: r.campaign,
      template_name: r.template_name,
      error: r.error,
      error_code: errorCodeOf(r.error),
      created_at: r.created_at,
      updated_at: r.updated_at,
      sent_at: r.sent_at,
      delivered_at: r.delivered_at,
      read_at: r.read_at,
      failed_at: r.failed_at,
      can_resend: (r.kind || "ticket") === "ticket" && !!r.order_id && order?.status === "COMPLETED",
    };
  });
}

const MSG_COLS = "id, order_id, phone, template_name, status, error, created_at, updated_at, sent_at, delivered_at, read_at, failed_at, kind, campaign, event_id, contact_id";

async function listMessages(input: any, deps: AdminDeps): Promise<AdminResult> {
  const kind = KINDS.includes(input.kind) ? input.kind : null;
  const status = STATUSES.includes(input.status) ? input.status : input.status === "undelivered" ? "undelivered" : null;
  const eventId = UUID_RE.test(String(input.event_id ?? "")) ? String(input.event_id) : null;
  const from = DAY_RE.test(String(input.from ?? "")) ? String(input.from) : null;
  const to = DAY_RE.test(String(input.to ?? "")) ? String(input.to) : null;
  const q = String(input.q ?? "").trim().slice(0, 80);
  const { page, pageSize, from: offset } = pageArgs(input);

  const { rows, error, truncated } = await readAll(() => {
    let query = deps.db.from("whatsapp_messages").select(MSG_COLS);
    if (kind) query = query.eq("kind", kind);
    if (status === "undelivered") query = query.in("status", ["queued", "accepted", "sent"]);
    else if (status) query = query.eq("status", status);
    if (from) query = query.gte("created_at", from + "T00:00:00Z");
    if (to) query = query.lt("created_at", nextDay(to) + "T00:00:00Z");
    return query.order("created_at", { ascending: false }).order("id", { ascending: true });
  }, MAX_ROWS);
  if (error) return fail(500, "read_failed");

  let list = await enrichMessages(deps.db, rows);
  const eventOptions = [...new Map(list.filter((m) => m.event_id).map((m) => [m.event_id, { id: m.event_id, title: m.event_title, date: m.event_date }])).values()]
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  if (eventId) list = list.filter((m) => m.event_id === eventId);
  if (q) {
    const qd = digits(q);
    const qt = fold(q);
    list = list.filter((m) => (qd.length >= 3 && digits(m.phone).includes(qd)) || (!!qt && fold(m.buyer_name).includes(qt)));
  }
  return ok({
    summary: summarize(list),
    total: list.length,
    page,
    page_size: pageSize,
    truncated,
    rows: list.slice(offset, offset + pageSize),
    event_options: eventOptions,
  });
}

async function listCampaigns(deps: AdminDeps): Promise<AdminResult> {
  const { rows, error } = await readAll(() =>
    deps.db.from("whatsapp_messages").select("id, campaign, event_id, status, created_at, sent_at").eq("kind", "promo").order("created_at", { ascending: false }).order("id", { ascending: true })
  );
  if (error) return fail(500, "read_failed");
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const key = r.campaign || "event:" + (r.event_id || "?");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const events = await readIn(deps.db, "events", "id, title, date, slug", "id", rows.map((r) => r.event_id));
  const eventById = new Map(events.map((e) => [e.id, e]));
  const campaigns = [...groups.entries()].map(([campaign, list]) => {
    const eventId = list.find((r) => r.event_id)?.event_id || (campaign.startsWith("event:") ? campaign.slice(6) : null);
    const ev = eventId ? eventById.get(eventId) : null;
    const times = list.map((r) => r.sent_at || r.created_at).filter(Boolean).sort();
    return {
      campaign,
      event_id: eventId,
      event_title: ev?.title ?? null,
      event_date: ev?.date ?? null,
      ...summarize(list),
      first_at: times[0] ?? null,
      last_at: times[times.length - 1] ?? null,
    };
  }).sort((a, b) => String(b.last_at || "").localeCompare(String(a.last_at || "")));
  return ok({ campaigns });
}

async function listCampaignEvents(deps: AdminDeps): Promise<AdminResult> {
  const today = deps.today ?? new Date().toISOString().slice(0, 10); // Africa/Ouagadougou = UTC+0
  const { data: events, error } = await deps.db
    .from("events")
    .select("id, title, date, city, country_code, slug, image_url, status")
    .eq("status", "PUBLISHED")
    .gte("date", today)
    .order("date", { ascending: true })
    .limit(200);
  if (error) return fail(500, "read_failed");
  const { rows: contacts, error: cErr } = await readAll(() =>
    deps.db.from("whatsapp_marketing_contacts").select("id, country").is("opted_out_at", null).not("opted_in_at", "is", null).order("id", { ascending: true })
  );
  if (cErr) return fail(500, "read_failed");
  const byCountry = new Map<string, number>();
  for (const c of contacts) byCountry.set(String(c.country || "").toUpperCase(), (byCountry.get(String(c.country || "").toUpperCase()) || 0) + 1);
  return ok({
    events: (events || []).map((e: any) => ({
      id: e.id, title: e.title, date: e.date, city: e.city, slug: e.slug, image_url: e.image_url,
      country: String(e.country_code || "").toUpperCase() || null,
      audience: byCountry.get(String(e.country_code || "").toUpperCase()) || 0,
    })),
  });
}

async function listContacts(input: any, deps: AdminDeps): Promise<AdminResult> {
  const state = ["in", "out"].includes(input.state) ? input.state : "all";
  const q = String(input.q ?? "").trim().slice(0, 80);
  const { page, pageSize, from } = pageArgs(input);
  const { rows, error } = await readAll(() =>
    deps.db.from("whatsapp_marketing_contacts")
      .select("id, phone, country, user_id, order_id, source, opted_in_at, opted_out_at, opt_out_reason, created_at, updated_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
  );
  if (error) return fail(500, "read_failed");
  const profiles = await readIn(deps.db, "profiles", "user_id, name", "user_id", rows.map((r) => r.user_id));
  const guests = await readIn(deps.db, "guest_orders", "order_id, name", "order_id", rows.map((r) => r.order_id));
  const pName = new Map(profiles.map((p) => [p.user_id, p.name]));
  const gName = new Map(guests.map((g) => [g.order_id, g.name]));
  let list = rows.map((r) => {
    const guest = r.order_id ? gName.get(r.order_id) : null;
    const name = (guest && !/^(invit[eé]|guest)$/i.test(String(guest).trim()) ? guest : null) || (r.user_id ? pName.get(r.user_id) : null) || null;
    return { ...r, name, opted_in: !!r.opted_in_at && !r.opted_out_at };
  });
  const counts = { total: list.length, opted_in: list.filter((c) => c.opted_in).length, opted_out: list.filter((c) => !!c.opted_out_at).length };
  if (state === "in") list = list.filter((c) => c.opted_in);
  if (state === "out") list = list.filter((c) => !!c.opted_out_at);
  if (q) {
    const qd = digits(q);
    const qt = fold(q);
    list = list.filter((c) => (qd.length >= 3 && digits(c.phone).includes(qd)) || (!!qt && fold(c.name).includes(qt)));
  }
  return ok({ counts, total: list.length, page, page_size: pageSize, rows: list.slice(from, from + pageSize) });
}

async function resend(input: any, deps: AdminDeps): Promise<AdminResult> {
  const id = String(input.message_id ?? "");
  if (!UUID_RE.test(id)) return fail(400, "message_id_required");
  const rawPhone = input.phone == null ? "" : String(input.phone).trim();
  const newPhone = rawPhone ? normalizeE164(rawPhone) : null;
  if (rawPhone && !newPhone) return fail(400, "invalid_phone");

  const { data: row, error } = await deps.db.from("whatsapp_messages").select(MSG_COLS).eq("id", id).maybeSingle();
  if (error) return fail(500, "read_failed");
  if (!row) return fail(404, "message_not_found");
  if ((row.kind || "ticket") !== "ticket" || !row.order_id) return fail(409, "not_a_ticket_message");
  const phone = newPhone || normalizeE164(row.phone);
  if (!phone) return fail(400, "invalid_phone");
  const phoneChanged = phone !== row.phone;
  // Delivered or read: only to a different number (e.g. the buyer gave the wrong one).
  if (!RESENDABLE.includes(row.status) && !phoneChanged) return fail(409, "already_delivered", { status: row.status });
  const now = deps.now ?? (() => new Date().toISOString());
  if (row.status === "queued" && Date.parse(now()) - Date.parse(row.updated_at || "") < STALE_QUEUED_MS) return fail(409, "busy");
  if (!deps.ticketConfig) return fail(503, "not_configured");
  if (!gateAllows(deps.gate, phone)) return fail(409, "send_disabled");

  const { data: order } = await deps.db
    .from("orders")
    .select("id, user_id, event_id, event_date_id, status, whatsapp_phone")
    .eq("id", row.order_id)
    .maybeSingle();
  if (!order) return fail(404, "order_not_found");
  if (order.status !== "COMPLETED") return fail(409, "order_not_completed", { order_status: order.status });

  // Claim exactly the row we read: a double tap or a second admin cannot send twice (a fresh "queued" row is
  // refused above). The previous wamid is dropped so a late receipt for the old attempt cannot touch this row.
  const { data: claimed } = await deps.db
    .from("whatsapp_messages")
    .update({ status: "queued", wa_message_id: null, updated_at: now() })
    .eq("id", row.id)
    .eq("status", row.status)
    .eq("updated_at", row.updated_at)
    .select("id");
  if (!Array.isArray(claimed) || claimed.length === 0) return fail(409, "busy");

  const { data: guest } = await deps.db.from("guest_orders").select("name").eq("order_id", order.id).maybeSingle();
  let profileName: string | null = null;
  if (order.user_id) {
    const { data } = await deps.db.from("profiles").select("name").eq("user_id", order.user_id).maybeSingle();
    profileName = data?.name ?? null;
  }
  try {
    const pkg = await deps.loadPackage(deps.db, order, { guestName: guest?.name, profileName });
    if (!pkg) throw new Error("no tickets to send");
    const wamid = await deps.sendTicket(deps.ticketConfig, {
      to: toWaId(phone),
      buyerName: pkg.buyerName,
      eventTitle: pkg.eventTitle,
      dateText: pkg.dateText,
      ticketsPath: pkg.ticketsPath,
    });
    const at = now();
    const accepted = {
      phone, wa_message_id: wamid, status: "accepted", sent_at: at, updated_at: at,
      delivered_at: null, read_at: null, failed_at: null, error: null,
      template_name: deps.ticketConfig.templateName,
    };
    // Only while the row is still exactly as our claim left it: a webhook that already stored a receipt for the
    // new message (it can only match once the new wamid is saved) is never moved back to "accepted".
    const saveAccepted = async () => {
      const { data, error } = await deps.db.from("whatsapp_messages").update(accepted)
        .eq("id", row.id).eq("status", "queued").is("wa_message_id", null).select("id");
      return { error, written: Array.isArray(data) && data.length > 0 };
    };
    let saved = await saveAccepted();
    if (saved.error) saved = await saveAccepted();
    let logErr: unknown = saved.error;
    if (!logErr && !saved.written) {
      // Nothing written and no error: either the first write did commit (response lost) or a receipt moved the row.
      const { data: cur } = await deps.db.from("whatsapp_messages").select("wa_message_id").eq("id", row.id).maybeSingle();
      if (cur?.wa_message_id !== wamid) logErr = "row changed before the result was saved";
    }
    if (logErr) {
      // The message is out (Meta accepted it): report success, but say the log could not be saved, and park the
      // row so it cannot be resent later: it stays "queued" with an updated_at far in the future, so it never
      // becomes a stale (resendable) queued row. Receipts for this send still land, because the webhook matches
      // by wa_message_id.
      console.error("[admin-whatsapp] resend sent but log update failed", row.id, wamid, (logErr as any)?.message || logErr);
      await deps.db.from("whatsapp_messages")
        .update({ phone, wa_message_id: wamid, status: "queued", error: "resend_log_unsaved", updated_at: LOG_UNSAVED_AT })
        .eq("id", row.id).eq("status", "queued").is("wa_message_id", null);
    }
    let orderPhoneUpdated = false;
    if (phoneChanged && order.whatsapp_phone !== phone) {
      const { error: oErr } = await deps.db.from("orders").update({ whatsapp_phone: phone }).eq("id", order.id);
      orderPhoneUpdated = !oErr;
    }
    console.log("[admin-whatsapp] resend accepted", row.id, maskE164(phone), phoneChanged ? "(new number)" : "");
    return ok({ ok: true, status: "accepted", phone: maskE164(phone), phone_changed: phoneChanged, order_phone_updated: orderPhoneUpdated, log_saved: !logErr });
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 500);
    const at = now();
    await deps.db.from("whatsapp_messages")
      .update({ phone, status: "failed", error: message, failed_at: at, updated_at: at })
      .eq("id", row.id);
    return fail(502, "send_failed", { detail: message, error_code: errorCodeOf(message) });
  }
}

async function optOut(input: any, deps: AdminDeps): Promise<AdminResult> {
  const id = String(input.contact_id ?? "");
  if (!UUID_RE.test(id)) return fail(400, "contact_id_required");
  const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const at = (deps.now ?? (() => new Date().toISOString()))();
  const { data, error } = await deps.db
    .from("whatsapp_marketing_contacts")
    .update({ opted_out_at: at, opt_out_reason: reason ? "admin: " + reason : "admin", updated_at: at })
    .eq("id", id)
    .is("opted_out_at", null)
    .select("id");
  if (error) return fail(500, "update_failed");
  if (!Array.isArray(data) || data.length === 0) return fail(409, "already_opted_out_or_missing");
  return ok({ ok: true });
}

async function optIn(input: any, deps: AdminDeps): Promise<AdminResult> {
  const id = String(input.contact_id ?? "");
  if (!UUID_RE.test(id)) return fail(400, "contact_id_required");
  if (input.confirm !== true) return fail(400, "confirm_required");
  const at = (deps.now ?? (() => new Date().toISOString()))();
  const { data, error } = await deps.db
    .from("whatsapp_marketing_contacts")
    .update({ opted_out_at: null, opt_out_reason: null, opted_in_at: at, updated_at: at })
    .eq("id", id)
    .not("opted_out_at", "is", null)
    .select("id");
  if (error) return fail(500, "update_failed");
  if (!Array.isArray(data) || data.length === 0) return fail(409, "not_opted_out_or_missing");
  return ok({ ok: true });
}

export function handleAdminWhatsApp(input: any, deps: AdminDeps): Promise<AdminResult> {
  const body = input && typeof input === "object" ? input : {};
  switch (body.action) {
    case "messages": return listMessages(body, deps);
    case "campaigns": return listCampaigns(deps);
    case "campaign_events": return listCampaignEvents(deps);
    case "contacts": return listContacts(body, deps);
    case "resend": return resend(body, deps);
    case "contact_opt_out": return optOut(body, deps);
    case "contact_opt_in": return optIn(body, deps);
    default: return Promise.resolve(fail(400, "unknown_action"));
  }
}
