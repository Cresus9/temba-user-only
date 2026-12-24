// deno-lint-ignore-file no-explicit-any
/**
 * WhatsApp in-chat booking: I/O around the pure state machine in bookingCore.ts.
 *
 * Called by whatsapp-webhook AFTER the Meta signature is verified and AFTER the existing
 * status / opt-out / OTP-fallback handling. Never throws: a booking problem must not change
 * the webhook's answer to Meta for the existing features.
 *
 * Reads: events, event_dates, ticket_types, get_effective_prices, orders, payments, ticket_links.
 * Writes: whatsapp_booking_sessions only. Orders and payments are created by the existing
 * create-pawapay-payment (create_order: true), which also holds stock and checks prices.
 */
import {
  COPY,
  alreadyProcessed,
  emptySession,
  isEventListable,
  isOptOutKeyword,
  normalizeBfMsisdn,
  parseInboundMessages,
  rememberMessageId,
  reduceBooking,
  sellableTicketTypes,
  textMessage,
  upcomingDates,
  type DateRow,
  type EngineDeps,
  type EventRow,
  type InboundMessage,
  type PaymentOutcome,
  type PaymentStatus,
  type Session,
  type Step,
  type Tier,
} from "./bookingCore.ts";
import type { ReplySender } from "./whatsappClient.ts";

export const SESSIONS_TABLE = "whatsapp_booking_sessions";

export type BookingDeps = {
  supabase: any;
  send: ReplySender;
  fetchFn?: (input: string, init?: any) => Promise<Response>;
  supabaseUrl: string;
  serviceRoleKey: string;
  now?: () => number;
};

/** On unless WHATSAPP_BOOKING_ENABLED is exactly "false". */
export function bookingEnabled(env: (name: string) => string | undefined): boolean {
  return String(env("WHATSAPP_BOOKING_ENABLED") ?? "").trim().toLowerCase() !== "false";
}

const EVENT_COLUMNS = "id, slug, title, date, time, city, location, status, is_permanent, deleted_at, ticket_types(id, name, price, available, max_per_order, sales_enabled)";
const DATE_COLUMNS = "id, event_id, date, start_time, end_time, status";

function rowToSession(phone: string, row: any): Session {
  const base = emptySession(phone);
  if (!row) return base;
  return {
    ...base,
    ...row,
    phone,
    step: (row.step || "idle") as Step,
    state: row.state && typeof row.state === "object" ? row.state : {},
    processed_message_ids: Array.isArray(row.processed_message_ids) ? row.processed_message_ids : [],
  };
}

export async function loadSession(supabase: any, phone: string): Promise<{ session: Session; exists: boolean } | null> {
  const { data, error } = await supabase.from(SESSIONS_TABLE).select("*").eq("phone", phone).maybeSingle();
  if (error) {
    console.error("[whatsapp-booking] session read failed:", error.message);
    return null;
  }
  return { session: rowToSession(phone, data), exists: Boolean(data) };
}

export async function saveSession(supabase: any, s: Session, exists: boolean): Promise<boolean> {
  const row = {
    phone: s.phone,
    step: s.step,
    event_id: s.event_id,
    event_date_id: s.event_date_id,
    ticket_type_id: s.ticket_type_id,
    quantity: s.quantity,
    provider: s.provider,
    payer_phone: s.payer_phone,
    unit_price: s.unit_price,
    total_amount: s.total_amount,
    order_id: s.order_id,
    payment_id: s.payment_id,
    state: s.state ?? {},
    processed_message_ids: s.processed_message_ids ?? [],
    updated_at: new Date().toISOString(),
  };
  if (!exists) {
    const { error } = await supabase.from(SESSIONS_TABLE).insert(row);
    if (!error) return true;
    if (error.code !== "23505") {
      console.error("[whatsapp-booking] session insert failed:", error.message);
      return false;
    }
  }
  const { error } = await supabase.from(SESSIONS_TABLE).update(row).eq("phone", s.phone);
  if (error) {
    console.error("[whatsapp-booking] session save failed:", error.message);
    return false;
  }
  return true;
}

async function loadDates(supabase: any, eventIds: string[]): Promise<DateRow[]> {
  if (!eventIds.length) return [];
  const out: DateRow[] = [];
  for (let i = 0; i < eventIds.length; i += 100) {
    const { data, error } = await supabase.from("event_dates").select(DATE_COLUMNS).in("event_id", eventIds.slice(i, i + 100));
    if (error) console.error("[whatsapp-booking] event_dates read failed:", error.message);
    out.push(...((data ?? []) as DateRow[]));
  }
  return out;
}

/** Live prices from get_effective_prices. Falls back to ticket_types.price if the RPC fails. */
async function effectivePrices(supabase: any, ids: string[], eventDateId: string | null): Promise<Map<string, { price: number; original: number | null }>> {
  const map = new Map<string, { price: number; original: number | null }>();
  if (!ids.length) return map;
  try {
    const { data, error } = await supabase.rpc("get_effective_prices", { p_ticket_type_ids: ids, p_event_date_id: eventDateId ?? null });
    if (error || !Array.isArray(data)) return map;
    for (const r of data) {
      const id = typeof r?.ticket_type_id === "string" ? r.ticket_type_id : "";
      const price = Number(r?.price);
      if (!id || !Number.isFinite(price) || price < 0) continue;
      const original = Number(r?.original_price);
      const promo = r?.is_promo === true && Number.isFinite(original) && original > price;
      map.set(id, { price: Math.round(price), original: promo ? Math.round(original) : null });
    }
  } catch (err) {
    console.error("[whatsapp-booking] get_effective_prices failed:", err instanceof Error ? err.message : err);
  }
  return map;
}

export function classifyPaymentResponse(httpStatus: number, body: any): PaymentOutcome {
  const code = String(body?.error_code ?? body?.code ?? body?.status ?? "").toUpperCase();
  if (code === "PRE_AUTH_REQUIRED" || body?.requires_otp === true) return { kind: "pre_auth_required" };
  if (code === "SOLD_OUT") return { kind: "sold_out" };
  if (code === "PRICE_CHANGED") return { kind: "price_changed" };
  if (code === "PROVIDER_MISMATCH") return { kind: "provider_mismatch" };
  if (code === "INVALID_OTP_CODE") return { kind: "invalid_otp", message: body?.message ?? null };
  const status = String(body?.status ?? "").toUpperCase();
  if (httpStatus >= 200 && httpStatus < 300 && body?.payment_id && ["ACCEPTED", "SUBMITTED", "PROCESSING", "ENQUEUED", "DUPLICATE_IGNORED", "COMPLETED", "PENDING"].includes(status)) {
    return { kind: "started", orderId: body?.order_id ?? null, paymentId: body?.payment_id ?? null };
  }
  const message = typeof body?.message === "string" && /[a-zà-ÿ]/i.test(body.message) && !/failed to|error|missing/i.test(body.message) ? body.message : null;
  return { kind: "error", message };
}

/**
 * Guest e-mail for a WhatsApp booking: "<payer digits>@temba.temp".
 *
 * orders has CHECK order_user_or_guest_check: a guest order (user_id null) needs a non-null
 * guest_email, and create-pawapay-payment stores buyer_email as guest_email. Without it the
 * insert fails (23514), which is what broke the first live WhatsApp payment on 2026-12-24.
 * "@temba.temp" is Temba's placeholder domain: finalize-order treats it as "no real e-mail",
 * so the paid ticket goes out on WhatsApp (to the payment phone) and no e-mail is attempted.
 */
export function guestPlaceholderEmail(phone: unknown): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits + "@temba.temp" : null;
}

/** Body for create-pawapay-payment. buyer_email is the @temba.temp placeholder, so the ticket is delivered on WhatsApp. */
export function buildPaymentBody(req: Parameters<EngineDeps["createPayment"]>[0]): Record<string, unknown> {
  const guestEmail = guestPlaceholderEmail(req.phone);
  return {
    ...(guestEmail ? { buyer_email: guestEmail } : {}),
    create_order: true,
    event_id: req.eventId,
    ...(req.eventDateId ? { event_date_id: req.eventDateId } : {}),
    ticket_quantities: { [req.ticketTypeId]: req.quantity },
    amount_major: Math.round(req.amount),
    currency: "XOF",
    phone: req.phone,
    provider: req.provider,
    payment_method: "mobile_money",
    price_mode: "effective",
    description: req.description,
    ...(req.otp ? { preAuthorisationCode: req.otp } : {}),
  };
}

/**
 * Record that the order came from a WhatsApp chat: whatsapp_opt_in = true and whatsapp_phone =
 * the buyer's WhatsApp number in E.164 ("+226XXXXXXXX", the format existing rows use).
 * create-pawapay-payment does not write these columns. Best effort: never fails the payment.
 * For guest orders finalize-order picks the payment (payer) phone first, so this matters when
 * the payer number differs from the WhatsApp number only as a fallback / record.
 */
export async function markOrderWhatsAppBuyer(supabase: any, orderId: string, buyerWhatsApp: unknown): Promise<void> {
  try {
    const msisdn = normalizeBfMsisdn(buyerWhatsApp);
    if (!msisdn) return;
    const { error } = await supabase
      .from("orders")
      .update({ whatsapp_opt_in: true, whatsapp_phone: "+" + msisdn })
      .eq("id", orderId)
      .is("user_id", null);
    if (error) console.error("[whatsapp-booking] order whatsapp fields not saved:", error.message);
  } catch (err) {
    console.error("[whatsapp-booking] order whatsapp fields not saved:", err instanceof Error ? err.message : err);
  }
}

export function makeEngineDeps(deps: BookingDeps): EngineDeps {
  const { supabase } = deps;
  const now = deps.now ?? (() => Date.now());
  const fetchFn = deps.fetchFn ?? fetch;
  const datesCache = new Map<string, DateRow[]>();

  const datesFor = async (event: EventRow) => {
    if (!datesCache.has(event.id)) {
      const rows = await loadDates(supabase, [event.id]);
      datesCache.set(event.id, rows);
    }
    return upcomingDates(event, datesCache.get(event.id), now());
  };

  return {
    now,
    listEvents: async () => {
      const { data, error } = await supabase.from("events").select(EVENT_COLUMNS).eq("status", "PUBLISHED").order("date", { ascending: true }).limit(300);
      if (error) {
        console.error("[whatsapp-booking] events read failed:", error.message);
        return [];
      }
      const events = ((data ?? []) as EventRow[]);
      const rows = await loadDates(supabase, events.map((e) => e.id));
      for (const e of events) datesCache.set(e.id, rows.filter((r) => r.event_id === e.id));
      return events
        .filter((e) => isEventListable(e, datesCache.get(e.id), now()))
        .sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")));
    },
    getEvent: async (eventId) => {
      const { data, error } = await supabase.from("events").select(EVENT_COLUMNS).eq("id", eventId).maybeSingle();
      if (error || !data) return null;
      return data as EventRow;
    },
    listDates: datesFor,
    listTiers: async (eventId, eventDateId) => {
      const { data, error } = await supabase
        .from("ticket_types")
        .select("id, event_id, name, price, available, max_per_order, sales_enabled")
        .eq("event_id", eventId);
      if (error) {
        console.error("[whatsapp-booking] ticket_types read failed:", error.message);
        return [];
      }
      const sellable = sellableTicketTypes(data ?? []);
      const prices = await effectivePrices(supabase, sellable.map((t) => t.id), eventDateId);
      return sellable
        .map((t): Tier => {
          const live = prices.get(t.id);
          return {
            id: t.id,
            name: String(t.name ?? "Billet"),
            price: live ? live.price : Math.round(Number(t.price) || 0),
            original: live ? live.original : null,
            available: Number(t.available) || 0,
            maxPerOrder: t.max_per_order != null ? Number(t.max_per_order) : null,
          };
        })
        .filter((t) => t.price > 0)
        .sort((a, b) => a.price - b.price);
    },
    createPayment: async (req) => {
      try {
        const res = await fetchFn(deps.supabaseUrl.replace(/\/$/, "") + "/functions/v1/create-pawapay-payment", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + deps.serviceRoleKey,
            apikey: deps.serviceRoleKey,
          },
          body: JSON.stringify(buildPaymentBody(req)),
        });
        const body = await res.json().catch(() => ({}));
        const outcome = classifyPaymentResponse(res.status, body);
        console.log("[whatsapp-booking] payment", outcome.kind, res.status);
        if (outcome.kind === "started" && outcome.orderId) {
          await markOrderWhatsAppBuyer(supabase, outcome.orderId, req.buyerWhatsApp ?? req.phone);
        }
        return outcome;
      } catch (err) {
        console.error("[whatsapp-booking] payment call failed:", err instanceof Error ? err.message : err);
        return { kind: "error", message: null };
      }
    },
    paymentStatus: async (orderId, paymentId) => {
      const none: PaymentStatus = { status: "none", link: null, title: null };
      try {
        let order: any = null;
        if (orderId) {
          const { data } = await supabase.from("orders").select("id, status, event_id").eq("id", orderId).maybeSingle();
          order = data;
        }
        let payments: any[] = [];
        if (orderId) {
          const { data } = await supabase.from("payments").select("id, status").eq("order_id", orderId);
          payments = data ?? [];
        } else if (paymentId) {
          const { data } = await supabase.from("payments").select("id, status, order_id").eq("id", paymentId);
          payments = data ?? [];
        }
        if (!order && !payments.length) return none;
        let title: string | null = null;
        if (order?.event_id) {
          const { data } = await supabase.from("events").select("title").eq("id", order.event_id).maybeSingle();
          title = data?.title ?? null;
        }
        const orderStatus = String(order?.status ?? "").toUpperCase();
        const payStatuses = payments.map((p) => String(p?.status ?? "").toLowerCase());
        if (orderStatus === "COMPLETED" || orderStatus === "PAID" || payStatuses.includes("completed") || payStatuses.includes("success")) {
          let link: string | null = null;
          if (order?.id) {
            const { data } = await supabase.from("ticket_links").select("token, expires_at, revoked_at").eq("order_id", order.id).is("revoked_at", null).maybeSingle();
            if (data?.token && (!data.expires_at || Date.parse(data.expires_at) > now())) link = "https://tembas.com/t/" + data.token;
          }
          return { status: "completed", link, title };
        }
        if (["CANCELLED", "FAILED", "EXPIRED", "REFUNDED"].includes(orderStatus)) return { status: "failed", link: null, title };
        if (payStatuses.length && payStatuses.every((p) => ["failed", "cancelled", "canceled", "rejected"].includes(p))) {
          return { status: "failed", link: null, title };
        }
        return { status: "pending", link: null, title };
      } catch (err) {
        console.error("[whatsapp-booking] status check failed:", err instanceof Error ? err.message : err);
        return { status: "pending", link: null, title: null };
      }
    },
  };
}

/**
 * Handle the inbound buyer messages of one webhook call. Returns how many messages were handled.
 * STOP / opt-out messages are left to the existing opt-out handling and get no booking reply.
 */
export async function handleBookingMessages(payload: any, deps: BookingDeps): Promise<number> {
  const messages = parseInboundMessages(payload).filter((m) => !isOptOutKeyword(m.text));
  if (!messages.length) return 0;
  const engine = makeEngineDeps(deps);
  let handled = 0;
  const byPhone = new Map<string, InboundMessage[]>();
  for (const m of messages) byPhone.set(m.from, [...(byPhone.get(m.from) ?? []), m]);

  for (const [phone, list] of byPhone) {
    const loaded = await loadSession(deps.supabase, phone);
    if (!loaded) {
      // Table missing (migration not applied) or DB error: tell the buyer once, change nothing else.
      for (const m of list) {
        try { await deps.send(phone, textMessage(COPY.unavailable)); } catch (_) { /* ignore */ }
        void m;
      }
      continue;
    }
    let session = loaded.session;
    let exists = loaded.exists;
    for (const m of list) {
      if (alreadyProcessed(session.processed_message_ids, m.id)) continue;
      let replies;
      try {
        const result = await reduceBooking(session, m, engine);
        session = result.session;
        replies = result.replies;
      } catch (err) {
        console.error("[whatsapp-booking] flow failed:", err instanceof Error ? err.message : err);
        replies = [textMessage(COPY.unavailable)];
      }
      session = { ...session, phone: normalizeBfMsisdn(phone) ?? phone, processed_message_ids: rememberMessageId(session.processed_message_ids, m.id) };
      // Save (including the message id) before replying, so a Meta retry of this message is a no-op.
      const saved = await saveSession(deps.supabase, session, exists);
      if (saved) exists = true;
      for (const r of replies) {
        try {
          await deps.send(phone, r);
        } catch (err) {
          console.error("[whatsapp-booking] reply failed:", err instanceof Error ? err.message : err);
        }
      }
      handled++;
    }
  }
  return handled;
}
