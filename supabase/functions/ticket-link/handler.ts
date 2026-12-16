// deno-lint-ignore-file no-explicit-any
/**
 * Core of the ticket-link function (no Deno.serve, no env) so it can be unit tested.
 *
 * view  : tickets of the order behind a /t/<token> link. Never returns buyer email, phone or payment data.
 *         A ticket id (the QR input) is only returned for a ticket that can still enter (VALID/ACTIVE,
 *         not transferred away, order not cancelled). Clients draw the QR with the SAME generator as
 *         the rest of the platform (web ticketQrPayload / app qrPayloadFromTicket), from that id.
 * claim : attaches a GUEST order (orders.user_id null) to the signed-in account only when the account's
 *         phone or e-mail matches the phone or e-mail used for the purchase. Holding the link is not enough.
 */
import { hashLinkToken, isLinkToken } from "../_shared/ticketLinks.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";

export type Viewer = { id: string; email?: string | null; phone?: string | null } | null;
export type TicketState = "valid" | "scanned" | "transferred" | "cancelled";

export const INVALID = { found: false } as const;

const PLACEHOLDER_EMAIL_DOMAIN = "@temba.temp";

function realEmail(value?: string | null): string | null {
  const v = String(value || "").trim().toLowerCase();
  if (!v || v.endsWith(PLACEHOLDER_EMAIL_DOMAIN) || !v.includes("@")) return null;
  return v;
}

function firstName(full?: string | null): string | null {
  const first = String(full || "").trim().split(/\s+/)[0] || "";
  if (!first || /^(invit[eé]|guest)$/i.test(first) || first.includes("@")) return null;
  return first.slice(0, 40);
}

export function contactsMatch(
  account: { emails: (string | null | undefined)[]; phones: (string | null | undefined)[] },
  purchase: { emails: (string | null | undefined)[]; phones: (string | null | undefined)[] },
): boolean {
  const accEmails = new Set(account.emails.map(realEmail).filter(Boolean) as string[]);
  if (purchase.emails.map(realEmail).some((e) => e && accEmails.has(e))) return true;
  const accPhones = new Set(account.phones.map((p) => normalizeE164(p)).filter(Boolean) as string[]);
  return purchase.phones.map((p) => normalizeE164(p)).some((p) => p && accPhones.has(p));
}

/** Link row for a token, or null when unknown, revoked or expired (same answer for all three). */
export async function resolveLink(supabase: any, token: unknown) {
  if (!isLinkToken(token)) return null;
  const { data: link } = await supabase
    .from("ticket_links")
    .select("id, order_id, expires_at, revoked_at, open_count")
    .eq("token_hash", await hashLinkToken(token))
    .maybeSingle();
  if (!link || link.revoked_at) return null;
  if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) return null;
  return link;
}

async function loadOrder(supabase: any, orderId: string) {
  const { data: order } = await supabase
    .from("orders")
    .select("id, user_id, event_id, event_date_id, status, guest_email")
    .eq("id", orderId)
    .maybeSingle();
  if (!order || (order.status !== "COMPLETED" && order.status !== "CANCELLED")) return null;
  return order;
}

async function purchaseContacts(supabase: any, order: any) {
  const { data: guests } = await supabase.from("guest_orders").select("name, email, phone").eq("order_id", order.id);
  const rows = (guests || []) as any[];
  return {
    name: rows.find((g) => g?.name)?.name ?? null,
    emails: [order.guest_email, ...rows.map((g) => g.email)],
    phones: rows.map((g) => g.phone),
  };
}

async function accountContacts(supabase: any, viewer: NonNullable<Viewer>) {
  const { data: profile } = await supabase.from("profiles").select("email, phone").eq("user_id", viewer.id).maybeSingle();
  return { emails: [viewer.email, profile?.email], phones: [viewer.phone, profile?.phone] };
}

export async function viewTicketLink(supabase: any, token: unknown, viewer: Viewer) {
  const link = await resolveLink(supabase, token);
  if (!link) return INVALID;
  const order = await loadOrder(supabase, link.order_id);
  if (!order) return INVALID;

  const { data: ticketRows } = await supabase
    .from("tickets")
    .select("id, status, user_id, ticket_type_id, event_date_id, scanned_at, created_at")
    .eq("order_id", order.id);
  const tickets = ((ticketRows || []) as any[]).sort((a, b) =>
    String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)));

  const { data: event } = await supabase
    .from("events")
    .select("title, date, time, venue, location, city, image_url, timezone")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!event) return INVALID;

  const ids = tickets.map((t) => t.id);
  const typeIds = [...new Set(tickets.map((t) => t.ticket_type_id).filter(Boolean))];
  const dateIds = [...new Set([order.event_date_id, ...tickets.map((t) => t.event_date_id)].filter(Boolean))];
  const [types, dates, transfers] = await Promise.all([
    typeIds.length ? supabase.from("ticket_types").select("id, name, price").in("id", typeIds) : { data: [] },
    dateIds.length ? supabase.from("event_dates").select("id, date, start_time").in("id", dateIds) : { data: [] },
    ids.length
      ? supabase.from("ticket_transfers").select("ticket_id, status").in("ticket_id", ids).in("status", ["COMPLETED", "USED"])
      : { data: [] },
  ]);
  const typeMap = new Map(((types.data || []) as any[]).map((r) => [r.id, r]));
  const dateMap = new Map(((dates.data || []) as any[]).map((r) => [r.id, r]));
  const transferred = new Set(((transfers.data || []) as any[]).map((r) => r.ticket_id));

  const orderCancelled = order.status === "CANCELLED";
  const out = tickets.map((t, index) => {
    const status = String(t.status || "").toUpperCase();
    // Moved to someone else by a completed transfer: the order link must not show its QR any more.
    const movedAway = transferred.has(t.id) && t.user_id && t.user_id !== order.user_id;
    let state: TicketState = "valid";
    if (orderCancelled || status === "CANCELLED" || status === "REFUNDED") state = "cancelled";
    else if (movedAway || status === "TRANSFERRED") state = "transferred";
    else if (status === "USED" || status === "SCANNED" || t.scanned_at) state = "scanned";
    else if (status !== "VALID" && status !== "ACTIVE") state = "cancelled";
    const type = typeMap.get(t.ticket_type_id) as any;
    const d = (dateMap.get(t.event_date_id) || dateMap.get(order.event_date_id)) as any;
    return {
      key: String(index + 1),
      id: state === "valid" ? String(t.id) : null,
      code: String(t.id).slice(0, 8).toUpperCase(),
      state,
      ticket_type_name: type?.name ?? null,
      price: type?.price != null ? Number(type.price) : null,
      event_date: d?.date ?? event.date ?? null,
      event_time: d?.start_time ?? event.time ?? null,
    };
  });

  const contacts = await purchaseContacts(supabase, order);
  let holder = firstName(contacts.name);
  if (!holder && order.user_id) {
    const { data: p } = await supabase.from("profiles").select("name").eq("user_id", order.user_id).maybeSingle();
    holder = firstName(p?.name);
  }

  const isGuestOrder = !order.user_id;
  let viewerKind: "owner" | "other_account" | "anonymous" = "anonymous";
  let claim: "match" | "mismatch" | null = null;
  if (viewer?.id) {
    viewerKind = order.user_id === viewer.id ? "owner" : "other_account";
    if (viewerKind === "other_account" && isGuestOrder && !orderCancelled) {
      claim = contactsMatch(await accountContacts(supabase, viewer), contacts) ? "match" : "mismatch";
    }
  }

  // Best effort, never blocks the answer.
  try {
    await supabase
      .from("ticket_links")
      .update({ last_opened_at: new Date().toISOString(), open_count: Number(link.open_count || 0) + 1 })
      .eq("id", link.id);
  } catch (_) { /* ignore */ }

  return {
    found: true,
    orderRef: String(order.id).slice(0, 8).toUpperCase(),
    orderCancelled,
    holder,
    viewer: viewerKind,
    claimable: isGuestOrder && !orderCancelled,
    claim,
    event: {
      title: event.title,
      date: event.date,
      time: event.time,
      venue: event.venue,
      location: event.location,
      city: event.city,
      image_url: event.image_url,
      timezone: event.timezone,
    },
    tickets: out,
  };
}

export type ClaimResult =
  | { result: "claimed"; count: number }
  | { result: "already_owner" }
  | { result: "mismatch" }
  | { result: "not_claimable" }
  | { result: "invalid" }
  | { result: "unauthenticated" };

export async function claimTicketLink(supabase: any, token: unknown, viewer: Viewer): Promise<ClaimResult> {
  if (!viewer?.id) return { result: "unauthenticated" };
  const link = await resolveLink(supabase, token);
  if (!link) return { result: "invalid" };
  const order = await loadOrder(supabase, link.order_id);
  if (!order || order.status !== "COMPLETED") return { result: "invalid" };
  if (order.user_id === viewer.id) return { result: "already_owner" };
  if (order.user_id) return { result: "not_claimable" };

  const contacts = await purchaseContacts(supabase, order);
  if (!contactsMatch(await accountContacts(supabase, viewer), contacts)) return { result: "mismatch" };

  // Only while still unowned: a parallel claim by someone else cannot be overwritten.
  const { data: updated, error } = await supabase
    .from("orders")
    .update({ user_id: viewer.id })
    .eq("id", order.id)
    .is("user_id", null)
    .select("id");
  if (error) throw error;
  if (!updated?.length) return { result: "not_claimable" };

  const { data: tickets } = await supabase.from("tickets").select("id, user_id").eq("order_id", order.id);
  let count = 0;
  for (const t of (tickets || []) as any[]) {
    if (t.user_id) continue; // a transferred ticket stays with its holder
    await supabase.from("tickets").update({ user_id: viewer.id }).eq("id", t.id).is("user_id", null);
    count += 1;
  }
  return { result: "claimed", count };
}
