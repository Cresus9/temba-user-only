// deno-lint-ignore-file no-explicit-any
/**
 * Paid ticket delivery: exactly one channel.
 * E-mail when the buyer has a real inbox. WhatsApp otherwise.
 * The other channel is not a fallback. A send error never fails finalization.
 */
import { sendTicketEmailForPayment } from "./ticketEmail.ts";
import {
  choosePaidTicketChannel,
  readAuthEmail,
  whatsAppHoldsChannel,
  type PaidChannelDecision,
  type PaidTicketChannel,
} from "./ticketChannel.ts";
import { realEmail } from "./email.ts";
import { sendWhatsAppTicketsForPayment } from "./whatsappTickets.ts";

export type DeliveryResult =
  | { channel: PaidTicketChannel }
  | { channel: "skipped"; reason: string };

export type DeliveryDeps = {
  sendEmail?: (supabase: any, paymentId: string, decision: PaidChannelDecision) => Promise<void>;
  sendWhatsApp?: (supabase: any, paymentId: string, decision: PaidChannelDecision) => Promise<unknown>;
  readAuthEmail?: (supabase: any, userId: string) => Promise<string | null>;
};

function shortError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, 500);
}

export async function deliverPaidOrderTickets(
  supabase: any,
  paymentId: string,
  deps: DeliveryDeps = {},
): Promise<DeliveryResult> {
  const sendEmail = deps.sendEmail ?? sendTicketEmailForPayment;
  const sendWhatsApp = deps.sendWhatsApp ?? ((db, id, decision) => sendWhatsAppTicketsForPayment(db, id, {}, decision));
  const authEmailOf = deps.readAuthEmail ?? readAuthEmail;
  try {
    const { data: payment, error: payErr } = await supabase
      .from("payments")
      .select("id, order_id, metadata")
      .eq("id", paymentId)
      .maybeSingle();
    if (payErr || !payment?.order_id) return { channel: "skipped", reason: "payment_unreadable" };

    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .select("id, user_id, status, guest_email")
      .eq("id", payment.order_id)
      .maybeSingle();
    if (orderErr || !order?.id || order.status !== "COMPLETED") {
      return { channel: "skipped", reason: "order_not_completed" };
    }

    const { data: guest } = await supabase
      .from("guest_orders")
      .select("email")
      .eq("order_id", order.id)
      .maybeSingle();
    let profileEmail: string | null = null;
    if (order.user_id) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("email")
        .eq("user_id", order.user_id)
        .maybeSingle();
      profileEmail = profile?.email ?? null;
    }
    let authEmail: string | null = null;
    if (order.user_id && !realEmail(profileEmail)) {
      authEmail = await authEmailOf(supabase, order.user_id);
    }

    const channel = choosePaidTicketChannel({
      hasAccount: Boolean(order.user_id),
      accountEmails: [profileEmail, authEmail],
      guestEmails: [guest?.email, order.guest_email],
    });

    const meta = payment.metadata && typeof payment.metadata === "object" ? payment.metadata : {};
    const emailAlreadySent = Boolean((meta as any).ticket_email_sent_at);
    let waHolds = false;
    try {
      const { data: wa, error: waErr } = await supabase
        .from("whatsapp_messages")
        .select("status")
        .eq("order_id", order.id)
        .maybeSingle();
      if (!waErr) waHolds = whatsAppHoldsChannel(wa?.status);
    } catch {
      waHolds = false;
    }

    const decision: PaidChannelDecision = { channel, authEmail };
    if (channel === "email") {
      if (waHolds) {
        console.log("[ticket-delivery] email skipped, whatsapp already holds", order.id);
        return { channel: "skipped", reason: "whatsapp_already_sent" };
      }
      await sendEmail(supabase, paymentId, decision);
      return { channel: "email" };
    }

    if (emailAlreadySent) {
      console.log("[ticket-delivery] whatsapp skipped, email already sent", order.id);
      return { channel: "skipped", reason: "email_already_sent" };
    }
    await sendWhatsApp(supabase, paymentId, decision);
    return { channel: "whatsapp" };
  } catch (err) {
    console.error("[ticket-delivery] failed, order kept:", shortError(err));
    return { channel: "skipped", reason: "error" };
  }
}
