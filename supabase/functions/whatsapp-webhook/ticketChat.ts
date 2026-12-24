// deno-lint-ignore-file no-explicit-any
/**
 * Sends paid tickets in the WhatsApp chat, and watches a started payment until they exist.
 *
 * Tickets are created by finalize-order (unchanged). This file only reads orders, tickets, events,
 * event_dates, ticket_types, guest_orders and ticket_links, and updates whatsapp_booking_sessions.
 * A ticket image that cannot be drawn, uploaded or sent is replaced by the ticket link.
 */
import { getOrCreateTicketLink } from "../_shared/ticketLinks.ts";
import {
  COPY,
  DELIVERY_LEASE_MS,
  SITE_ORIGIN,
  buttonsMessage,
  carriedState,
  clockText,
  eventPlace,
  formatContactPhone,
  paymentButtons,
  retryButtons,
  shortDay,
  textMessage,
  waIdToE164,
  type EngineDeps,
  type OutMessage,
  type Watch,
} from "./bookingCore.ts";
import type { TicketImageInput } from "./ticketImage.ts";

export type ChatTicket = Omit<TicketImageInput, "qr" | "specimen"> & { id: string };

export type ChatDeps = {
  supabase: any;
  send: (to: string, msg: OutMessage) => Promise<void>;
  /** PNG of one ticket with its scannable QR. */
  renderTicket?: (ticket: ChatTicket) => Promise<Uint8Array>;
  /** Uploads a PNG to WhatsApp and returns the media id. */
  uploadImage?: (png: Uint8Array) => Promise<string>;
  getLink?: (supabase: any, orderId: string) => Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const SESSIONS = "whatsapp_booking_sessions";
export const MAX_TICKET_IMAGES = 5;
/** After the Orange Money code: how long to wait for the ticket before saying the payment is pending. */
export const QUIET_MS = 15_000;
/** How long the watch goes on in the background (the edge runtime stops at 150 s). */
export const WATCH_MS = 100_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type OrderTickets = { eventTitle: string; holder: string | null; contactPhone: string | null; tickets: ChatTicket[] };

/** Valid tickets of a paid order, or null while finalize-order has not created them yet. */
export async function loadOrderTickets(supabase: any, orderId: string): Promise<OrderTickets | null> {
  const { data: order } = await supabase.from("orders").select("id, event_id, event_date_id, status").eq("id", orderId).maybeSingle();
  if (!order) return null;
  const { data: rows, error } = await supabase
    .from("tickets")
    .select("id, status, ticket_type_id, event_date_id, unit_price_paid, created_at")
    .eq("order_id", orderId);
  if (error) throw new Error("tickets read: " + error.message);
  const tickets = ((rows ?? []) as any[])
    .filter((t) => ["VALID", "ACTIVE"].includes(String(t.status ?? "").toUpperCase()))
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || String(a.id).localeCompare(String(b.id)));
  if (!tickets.length) return null;

  const typeIds = [...new Set(tickets.map((t) => t.ticket_type_id).filter(Boolean))];
  const dateIds = [...new Set([order.event_date_id, ...tickets.map((t) => t.event_date_id)].filter(Boolean))];
  const [event, types, dates, guest] = await Promise.all([
    supabase.from("events").select("title, date, time, venue, location, city").eq("id", order.event_id).maybeSingle(),
    typeIds.length ? supabase.from("ticket_types").select("id, name").in("id", typeIds) : { data: [] },
    dateIds.length ? supabase.from("event_dates").select("id, date, start_time").in("id", dateIds) : { data: [] },
    supabase.from("guest_orders").select("name, phone").eq("order_id", orderId).limit(1).maybeSingle(),
  ]);
  const typeName = new Map(((types.data ?? []) as any[]).map((r) => [r.id, String(r.name ?? "").trim()]));
  const dateRow = new Map(((dates.data ?? []) as any[]).map((r) => [r.id, r]));
  const ev = event.data ?? {};
  const holder = guest.data?.name ? String(guest.data.name) : null;
  return {
    eventTitle: String(ev.title ?? "votre événement").trim(),
    holder,
    contactPhone: guest.data?.phone ?? null,
    tickets: tickets.map((t, i): ChatTicket => {
      const d = dateRow.get(t.event_date_id) ?? dateRow.get(order.event_date_id);
      const day = String(d?.date ?? ev.date ?? "").slice(0, 10);
      const time = /^(\d{1,2}):(\d{2})/.exec(String(d?.start_time ?? ev.time ?? ""));
      return {
        id: String(t.id),
        eventTitle: String(ev.title ?? "Événement").trim(),
        dateLabel: shortDay(day) ? shortDay(day) + " " + day.slice(0, 4) : "Date à confirmer",
        timeLabel: time ? time[1].padStart(2, "0") + ":" + time[2] : null,
        place: eventPlace(ev),
        tierName: typeName.get(t.ticket_type_id) || "Billet",
        holder,
        price: Number(t.unit_price_paid) > 0 ? Number(t.unit_price_paid) : null,
        ticketCode: String(t.id).slice(0, 8).toUpperCase(),
        orderCode: String(orderId).slice(0, 8).toUpperCase(),
        index: i + 1,
        total: tickets.length,
      };
    }),
  };
}

async function readSession(supabase: any, phone: string): Promise<any | null> {
  const { data } = await supabase.from(SESSIONS).select("step, state, order_id, updated_at").eq("phone", phone).maybeSingle();
  return data ?? null;
}

/**
 * One delivery per order: the watch and « Vérifier paiement » can both see the ticket at the same time.
 * Compare-and-set on updated_at. A delivery that stopped half-way can start again after DELIVERY_LEASE_MS.
 */
export async function claimDelivery(supabase: any, phone: string, orderId: string, nowMs: number): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await readSession(supabase, phone);
    if (!row) return true; // no session to protect: better twice than never
    const state = row.state ?? {};
    const mine = row.order_id === orderId;
    if (mine) {
      const age = nowMs - Date.parse(row.updated_at ?? "");
      if (row.step === "delivering" && age < DELIVERY_LEASE_MS) return false;
    } else if (state.last_delivered_order === orderId) return false;
    const { data, error } = await supabase
      .from(SESSIONS)
      .update({
        ...(mine ? { step: "delivering" } : {}),
        state: { ...state, last_delivered_order: orderId },
        updated_at: new Date(nowMs).toISOString(),
      })
      .eq("phone", phone)
      .eq("updated_at", row.updated_at)
      .select("phone");
    if (error) {
      console.error("[whatsapp-booking] delivery claim failed:", error.message);
      return true;
    }
    if (data?.length) return true;
  }
  return false;
}

/** Ends the booking (delivered) or gives « Vérifier paiement » another chance (not delivered). */
async function settle(supabase: any, phone: string, orderId: string, delivered: boolean, nowMs: number): Promise<void> {
  const row = await readSession(supabase, phone);
  if (!row || row.order_id !== orderId) return; // the buyer already moved on to something else
  const patch = delivered
    ? {
      step: "idle", event_id: null, event_date_id: null, ticket_type_id: null, quantity: null, provider: null, payer_phone: null,
      unit_price: null, total_amount: null, order_id: null, payment_id: null,
      state: { ...carriedState(row.state), seen: true, last_delivered_order: orderId },
    }
    : { step: "awaiting_payment" };
  const { error } = await supabase
    .from(SESSIONS)
    .update({ ...patch, updated_at: new Date(nowMs).toISOString() })
    .eq("phone", phone)
    .eq("order_id", orderId);
  if (error) console.error("[whatsapp-booking] session after delivery not saved:", error.message);
}

export type Delivery = "not_ready" | "already" | "sent" | "failed";

/** Confirmation, one image per ticket (5 at most), then how to find the ticket in the app. */
export async function deliverTickets(deps: ChatDeps, phone: string, orderId: string): Promise<Delivery> {
  const { supabase } = deps;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? defaultSleep;
  const order = await loadOrderTickets(supabase, orderId);
  if (!order) return "not_ready";
  if (!(await claimDelivery(supabase, phone, orderId, now()))) return "already";

  const trySend = async (msg: OutMessage): Promise<boolean> => {
    try {
      await deps.send(phone, msg);
      return true;
    } catch (err) {
      console.error("[whatsapp-booking] ticket message failed:", say(err));
      return false;
    }
  };
  const total = order.tickets.length;
  const token = await (deps.getLink ?? getOrCreateTicketLink)(supabase, orderId).catch(() => null);
  const link = SITE_ORIGIN + (token ? "/t/" + token : "/find-tickets");

  await trySend(textMessage(COPY.paid(order.holder, order.eventTitle, total)));
  let images = 0;
  for (const t of order.tickets.slice(0, MAX_TICKET_IMAGES)) {
    try {
      if (!deps.renderTicket || !deps.uploadImage) throw new Error("ticket images not configured");
      const mediaId = await deps.uploadImage(await deps.renderTicket(t));
      const caption = COPY.ticketCaption({
        index: t.index, total, title: t.eventTitle, tier: t.tierName, holder: t.holder ?? null,
        when: [t.dateLabel, clockText(t.timeLabel)].filter(Boolean).join(" · "),
        link: t.index === 1 && token ? link : null,
      });
      await deps.send(phone, { type: "image", mediaId, caption });
      images++;
    } catch (err) {
      console.error("[whatsapp-booking] ticket image failed, link used instead:", say(err));
    }
  }
  let delivered = images > 0;
  if (images < total) delivered = (await trySend(textMessage(COPY.ticketLinkOnly(total, link)))) || delivered;
  if (delivered) {
    if (images) await sleep(1500); // WhatsApp needs a moment to show the image: keep the app message after it
    const contact = formatContactPhone(order.contactPhone ?? waIdToE164(phone) ?? phone);
    await trySend(textMessage(COPY.appInvite(contact, total)));
  }
  await settle(supabase, phone, orderId, delivered, now());
  console.log("[whatsapp-booking] tickets", delivered ? "sent" : "not sent", orderId, images + "/" + total + " images");
  return delivered ? "sent" : "failed";
}

/**
 * Checks the payment every few seconds and sends the ticket as soon as it exists. For an Orange Money
 * code nothing is said before QUIET_MS, then one message with « Vérifier paiement ». With background
 * time (EdgeRuntime.waitUntil) it keeps watching up to WATCH_MS. Never throws.
 */
export async function watchPayment(deps: ChatDeps, engine: Pick<EngineDeps, "paymentStatus">, phone: string, watch: Watch, inBackground: boolean): Promise<void> {
  const { supabase } = deps;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? defaultSleep;
  const orderId = watch.orderId;
  const limit = inBackground ? WATCH_MS : watch.mode === "push" ? 0 : QUIET_MS;
  const start = now();
  let slept = 0;
  let told = watch.mode === "push";
  const wait = async (ms: number) => {
    await sleep(ms);
    slept += ms;
  };
  const stillHere = async () => (await readSession(supabase, phone))?.order_id === orderId;
  try {
    if (!limit) return;
    if (watch.mode !== "ready") await wait(2000);
    for (;;) {
      let paid = false;
      try {
        const st = await engine.paymentStatus(orderId, null);
        if (st.status === "failed") {
          if (await stillHere()) {
            await supabase.from(SESSIONS)
              .update({ step: "awaiting_payment", order_id: null, payment_id: null, updated_at: new Date(now()).toISOString() })
              .eq("phone", phone).eq("order_id", orderId);
            await deps.send(phone, buttonsMessage(COPY.failed, retryButtons()));
          }
          return;
        }
        paid = st.status === "completed";
        if (paid && (await deliverTickets(deps, phone, orderId)) !== "not_ready") return;
      } catch (err) {
        console.error("[whatsapp-booking] payment watch:", say(err));
      }
      const elapsed = Math.max(slept, now() - start);
      if (!told && elapsed >= QUIET_MS) {
        told = true;
        if (await stillHere()) await deps.send(phone, buttonsMessage(paid ? COPY.preparingTicket : COPY.stillProcessing, paymentButtons()));
      }
      if (elapsed >= limit) return;
      await wait(elapsed < 20_000 ? 2500 : 5000);
    }
  } catch (err) {
    console.error("[whatsapp-booking] payment watch stopped:", say(err));
  }
}
