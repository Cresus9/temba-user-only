// deno-lint-ignore-file no-explicit-any
/**
 * Send the buyer's tickets on WhatsApp after the order is COMPLETED.
 *
 * Contract (finalize-order depends on it):
 *  - NEVER throws and never blocks the order or the ticket email.
 *  - Silent no-op unless WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TEMPLATE_NAME are set.
 *    With no env vars it does not even query the database.
 *  - Kill switch: unless WHATSAPP_SEND_ENABLED=true, only numbers in WHATSAPP_TEST_ALLOWLIST get a message
 *    (checked before anything is written, so a skipped buyer can still be sent later).
 *  - Paid orders use one channel (ticketChannel.ts). A real inbox gets e-mail only, so this
 *    sender skips with email_channel. Phone-only accounts and guests with no real e-mail get
 *    WhatsApp. A ticket e-mail already recorded on the payment skips WhatsApp (email_already_sent).
 *    Account phone: whatsapp_phone, payment, profile, `<digits>@temba.temp`.
 *    Guest phone: payment, whatsapp_phone, guest_orders.phone.
 *  - Free-ticket claims still require orders.whatsapp_opt_in (claim-free-ticket sets it only when a number was given).
 *  - If the migration is not applied yet (missing column or table) it is a no-op.
 *  - At most one message per order: a whatsapp_messages row (unique order_id) is claimed first.
 *    A failure is recorded on that row and is NOT retried automatically.
 *  - A send error never throws back to finalize-order.
 */
import {
  gateAllows,
  readSendGate,
  readWhatsAppConfig,
  sendTicketTemplate,
  type FetchLike,
  type SendGate,
  type WhatsAppConfig,
} from "./whatsappCloud.ts";
import {
  choosePaidTicketChannel,
  phoneForPaidWhatsApp,
  readAuthEmail,
  type PaidChannelDecision,
} from "./ticketChannel.ts";
import { realEmail } from "./email.ts";
import {
  maskE164,
  normalizeE164,
  readPaymentPhone,
  resolveBuyerWhatsAppPhone,
  toWaId,
  type BuyerPhoneSource,
} from "./whatsappPhone.ts";
import type { TicketPackage } from "./whatsappTicketData.ts";

export type WhatsAppOutcome =
  | { status: "skipped"; reason: string }
  | { status: "sent"; waMessageId: string }
  | { status: "failed"; error: string };

export type WhatsAppDeps = {
  config?: WhatsAppConfig | null;
  gate?: SendGate;
  fetchFn?: FetchLike;
  loadPackage?: (
    supabase: any,
    order: any,
    names: { guestName?: string | null; profileName?: string | null },
  ) => Promise<TicketPackage | null>;
};

const skip = (reason: string): WhatsAppOutcome => ({ status: "skipped", reason });

function shortError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, 500);
}

async function defaultLoadPackage(supabase: any, order: any, names: any) {
  // Imported lazily: only loaded when a message is really going out.
  const { loadTicketPackage } = await import("./whatsappTicketData.ts");
  return loadTicketPackage(supabase, order, names);
}

export async function sendWhatsAppTicketsForPayment(
  supabase: any,
  paymentId: string,
  deps: WhatsAppDeps = {},
  decision?: PaidChannelDecision,
): Promise<WhatsAppOutcome> {
  try {
    const config = deps.config === undefined ? readWhatsAppConfig() : deps.config;
    if (!config) return skip("not_configured");
    const gate = deps.gate ?? readSendGate(undefined, (raw) => normalizeE164(raw));
    // Switched off with an empty allowlist: do not even read the database.
    if (!gate.enabled && gate.allowlist.length === 0) return skip("send_disabled");

    const { data: payment, error: payErr } = await supabase
      .from("payments")
      .select("id, order_id, metadata")
      .eq("id", paymentId)
      .maybeSingle();
    if (payErr || !payment?.order_id) return skip("payment_unreadable");
    const meta = payment.metadata && typeof payment.metadata === "object" ? payment.metadata : {};
    return await sendForOrder(supabase, payment.order_id, {
      config,
      gate,
      paymentId: payment.id,
      paymentPhone: readPaymentPhone(meta),
      paymentEmail: (meta as any).email,
      requireOptIn: false,
      emailAlreadySent: Boolean((meta as any).ticket_email_sent_at),
      decision,
    }, deps);
  } catch (err) {
    // Same containment as before: never throw back into finalize-order.
    console.error("[whatsapp-tickets] failed, order and email kept:", shortError(err));
    return { status: "failed", error: shortError(err) };
  }
}

/**
 * Free-ticket claim (claim-free-ticket): same template, kill switch and one-message-per-order
 * claim as paid orders, but the order has no payment. Still requires whatsapp_opt_in: claim-free-ticket
 * sets it and orders.whatsapp_phone only when the claimant gave a phone number. Never throws.
 */
export async function sendWhatsAppTicketsForOrder(
  supabase: any,
  orderId: string,
  deps: WhatsAppDeps = {},
): Promise<WhatsAppOutcome> {
  try {
    const config = deps.config === undefined ? readWhatsAppConfig() : deps.config;
    if (!config) return skip("not_configured");
    const gate = deps.gate ?? readSendGate(undefined, (raw) => normalizeE164(raw));
    if (!gate.enabled && gate.allowlist.length === 0) return skip("send_disabled");
    if (!orderId) return skip("order_not_completed");
    return await sendForOrder(supabase, orderId, {
      config,
      gate,
      paymentId: null,
      paymentPhone: null,
      paymentEmail: null,
      requireOptIn: true,
    }, deps);
  } catch (err) {
    console.error("[whatsapp-tickets] failed, ticket kept:", shortError(err));
    return { status: "failed", error: shortError(err) };
  }
}

async function sendForOrder(
  supabase: any,
  orderId: string,
  ctx: {
    config: WhatsAppConfig;
    gate: SendGate;
    paymentId: string | null;
    paymentPhone: unknown;
    paymentEmail: unknown;
    requireOptIn: boolean;
    emailAlreadySent?: boolean;
    decision?: PaidChannelDecision;
  },
  deps: WhatsAppDeps,
): Promise<WhatsAppOutcome> {
  const { config, gate } = ctx;
  let claimedOrderId: string | null = null;
  try {
    // Selecting the new columns fails until the migration is applied: that is the "off" state.
    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .select("id, user_id, event_id, event_date_id, status, guest_email, whatsapp_opt_in, whatsapp_phone")
      .eq("id", orderId)
      .maybeSingle();
    if (orderErr) return skip("migration_not_applied");
    if (!order?.id || order.status !== "COMPLETED") return skip("order_not_completed");
    // Free claims only. Paid orders are decided by choosePaidTicketChannel.
    if (ctx.requireOptIn && order.whatsapp_opt_in !== true) return skip("no_opt_in");

    const { data: guest } = await supabase
      .from("guest_orders")
      .select("name, email, phone")
      .eq("order_id", order.id)
      .maybeSingle();
    let profile: { name?: string | null; email?: string | null; phone?: string | null } | null = null;
    if (order.user_id) {
      const { data } = await supabase
        .from("profiles")
        .select("name, email, phone")
        .eq("user_id", order.user_id)
        .maybeSingle();
      profile = data;
    }
    let resolved: { phone: string; source: BuyerPhoneSource } | null = null;
    if (ctx.requireOptIn) {
      // Free claims keep the old lookup. Paid orders use phoneForPaidWhatsApp below.
      resolved = resolveBuyerWhatsAppPhone({
        whatsappPhone: order.whatsapp_phone,
        paymentPhone: ctx.paymentPhone,
        profilePhone: profile?.phone,
        guestPhone: guest?.phone,
        emails: [profile?.email, order.guest_email, guest?.email, ctx.paymentEmail],
      });
    } else {
      let authEmail = ctx.decision?.authEmail ?? null;
      if (!ctx.decision && order.user_id && !realEmail(profile?.email)) {
        authEmail = await readAuthEmail(supabase, order.user_id);
      }
      const channel = ctx.decision?.channel ?? choosePaidTicketChannel({
        hasAccount: Boolean(order.user_id),
        accountEmails: [profile?.email, authEmail],
        guestEmails: [guest?.email, order.guest_email],
      });
      if (channel === "email") return skip("email_channel");
      if (ctx.emailAlreadySent) return skip("email_already_sent");
      resolved = phoneForPaidWhatsApp({
        hasAccount: Boolean(order.user_id),
        whatsappPhone: order.whatsapp_phone,
        paymentPhone: ctx.paymentPhone,
        profilePhone: profile?.phone,
        guestPhone: guest?.phone,
        accountEmails: [profile?.email, authEmail],
      });
    }
    let source: BuyerPhoneSource | null = resolved?.source ?? null;
    const phone = resolved?.phone ?? null;
    if (!phone || !source) return skip("no_valid_phone");

    // Kill switch, before the claim row: nothing is written for a buyer who is not allowed yet.
    if (!gateAllows(gate, phone)) return skip("send_disabled");

    // Claim: the unique order_id makes a retry or a parallel call a no-op.
    const { error: claimErr } = await supabase
      .from("whatsapp_messages")
      .insert({ order_id: order.id, payment_id: ctx.paymentId, phone, status: "queued", template_name: config.templateName });
    if (claimErr) return skip(claimErr.code === "23505" ? "already_handled" : "log_table_unavailable");
    claimedOrderId = order.id;

    const load = deps.loadPackage ?? defaultLoadPackage;
    const pkg = await load(supabase, order, { guestName: guest?.name, profileName: profile?.name });
    if (!pkg) throw new Error("no tickets to send");

    const waMessageId = await sendTicketTemplate(
      config,
      {
        to: toWaId(phone),
        buyerName: pkg.buyerName,
        eventTitle: pkg.eventTitle,
        dateText: pkg.dateText,
        ticketsPath: pkg.ticketsPath,
      },
      deps.fetchFn,
    );
    const now = new Date().toISOString();
    await supabase
      .from("whatsapp_messages")
      .update({ wa_message_id: waMessageId, status: "accepted", sent_at: now, updated_at: now, error: null })
      .eq("order_id", order.id);
    console.log("[whatsapp-tickets] accepted", order.id, maskE164(phone), source);
    return { status: "sent", waMessageId };
  } catch (err) {
    const message = shortError(err);
    console.error("[whatsapp-tickets] failed, order and email kept:", message);
    if (claimedOrderId) {
      try {
        const now = new Date().toISOString();
        await supabase
          .from("whatsapp_messages")
          .update({ status: "failed", error: message, failed_at: now, updated_at: now })
          .eq("order_id", claimedOrderId);
      } catch (_) { /* logging must not throw either */ }
    }
    return { status: "failed", error: message };
  }
}

/**
 * Run the send without holding the finalize response when the runtime allows it
 * (EdgeRuntime.waitUntil); otherwise await it. Either way it cannot throw.
 */
export async function runWhatsAppTickets(supabase: any, paymentId: string, deps: WhatsAppDeps = {}): Promise<void> {
  try {
    if (!(deps.config === undefined ? readWhatsAppConfig() : deps.config)) return;
    const job = sendWhatsAppTicketsForPayment(supabase, paymentId, deps).then(() => undefined);
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime && typeof runtime.waitUntil === "function") {
      runtime.waitUntil(job);
      return;
    }
    await job;
  } catch (err) {
    console.error("[whatsapp-tickets] runner:", shortError(err));
  }
}

/** Same as runWhatsAppTickets, for an order without a payment (free-ticket claim). Never throws. */
export async function runWhatsAppTicketsForOrder(supabase: any, orderId: string, deps: WhatsAppDeps = {}): Promise<void> {
  try {
    if (!(deps.config === undefined ? readWhatsAppConfig() : deps.config)) return;
    const job = sendWhatsAppTicketsForOrder(supabase, orderId, deps).then((o) => {
      console.log("[whatsapp-tickets] free claim", orderId, o.status, o.status === "skipped" ? o.reason : "");
    });
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime && typeof runtime.waitUntil === "function") {
      runtime.waitUntil(job);
      return;
    }
    await job;
  } catch (err) {
    console.error("[whatsapp-tickets] runner:", shortError(err));
  }
}
