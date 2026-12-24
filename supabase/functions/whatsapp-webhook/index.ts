// deno-lint-ignore-file no-explicit-any
/**
 * whatsapp-webhook (verify_jwt = false: called by Meta)
 *
 * GET  : Meta's subscription handshake. Echoes hub.challenge when hub.verify_token matches
 *        WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 * POST : delivery statuses (sent / delivered / read / failed) for ticket and promo messages. The body must
 *        carry a valid X-Hub-Signature-256 (HMAC with WHATSAPP_APP_SECRET), otherwise 401.
 *        Updates public.whatsapp_messages by wa_message_id and never moves a status backwards.
 *        Marketing opt-out: an inbound "STOP" / "Arrêt" / "désabonner" message, or a failed status with
 *        Meta code 131050 (user stopped marketing), sets whatsapp_marketing_contacts.opted_out_at.
 *        No WhatsApp reply is ever sent.
 *        OTP fallback: a failed status on an OTP row (kind otp, or template temba_code_v1 —
 *        including Meta 131026 undeliverable, 131047, 131049) sends that still-valid code by
 *        Twilio SMS, once. sms_fallback_at makes a duplicate webhook a no-op.
 *
 * Secrets: WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET, SUPABASE_URL,
 * SUPABASE_SERVICE_ROLE_KEY. OTP SMS also needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
 * TWILIO_PHONE_NUMBER. WHATSAPP_OTP_TEMPLATE_NAME overrides the default temba_code_v1
 * when matching rows that were logged before kind was set.
 *
 * In-chat booking: inbound buyer messages are answered with the booking flow (bookingHandler.ts),
 * after the handling above. Needs the whatsapp_booking_sessions table, WHATSAPP_TOKEN and
 * WHATSAPP_PHONE_NUMBER_ID. WHATSAPP_BOOKING_ENABLED=false turns it off (webhook behaves as before).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { DEFAULT_OTP_TEMPLATE_NAME, nextStatus, readOtpWhatsAppConfig } from "../_shared/whatsappCloud.ts";
import { deliverOtpSmsFallback } from "../_shared/otpSmsFallback.ts";
import { readTwilioConfig, sendTwilioSMS } from "../_shared/otpSms.ts";
import { checkVerifyHandshake, parseStatusUpdates, verifyMetaSignature } from "../_shared/whatsappWebhook.ts";
import { META_MARKETING_STOPPED, parseInboundOptOuts } from "../_shared/whatsappPromo.ts";
import { parseInboundMessages } from "./bookingCore.ts";
import { bookingEnabled, handleBookingMessages } from "./bookingHandler.ts";
import { makeImageUploader, makeReplySender, makeTyping, readReplySenderConfig } from "./whatsappClient.ts";
import { renderTicketPng } from "./ticketImage.ts";
import { chatTicketQrPayload, qrMatrix } from "./ticketQr.ts";

/**
 * Marks a marketing contact as opted out. Only when the STOP (or the failed send) is newer than the
 * consent: a late or repeated STOP must not cancel a fresh opt-in given afterwards.
 */
async function optOut(supabase: any, phone: string, reason: string, at: string) {
  const { error } = await supabase
    .from("whatsapp_marketing_contacts")
    .update({ opted_out_at: at, opt_out_reason: reason, updated_at: new Date().toISOString() })
    .eq("phone", phone)
    .is("opted_out_at", null)
    .lt("opted_in_at", at);
  if (error) console.error("[whatsapp-webhook] opt-out failed:", error.message);
}

const text = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

const OTP_COLUMNS = "id, status, phone, kind, template_name, campaign, sms_fallback_at";

/** Prefer the OTP columns. If the migration is not applied yet, fall back so ticket statuses still move. */
async function loadTrackedMessage(supabase: any, waMessageId: string) {
  const first = await supabase.from("whatsapp_messages").select(OTP_COLUMNS).eq("wa_message_id", waMessageId).maybeSingle();
  if (!first.error) return first.data;
  console.error("[whatsapp-webhook] extended read failed:", first.error.message);
  const second = await supabase.from("whatsapp_messages").select("id, status, phone").eq("wa_message_id", waMessageId).maybeSingle();
  if (second.error) {
    console.error("[whatsapp-webhook] read failed:", second.error.message);
    return null;
  }
  return second.data;
}

Deno.serve(async (req) => {
  try {
    if (req.method === "GET") {
      const challenge = checkVerifyHandshake(new URL(req.url), Deno.env.get("WHATSAPP_WEBHOOK_VERIFY_TOKEN") || "");
      return challenge === null ? text("forbidden", 403) : text(challenge);
    }
    if (req.method !== "POST") return text("method not allowed", 405);

    const raw = await req.text();
    const ok = await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), Deno.env.get("WHATSAPP_APP_SECRET") || "");
    if (!ok) return text("invalid signature", 401);

    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      return text("ok"); // signed but not JSON: nothing to do, do not make Meta retry
    }
    const updates = parseStatusUpdates(payload);
    const stops = parseInboundOptOuts(payload);
    // In-chat booking: buyer messages (text, button and list replies). Off when WHATSAPP_BOOKING_ENABLED=false.
    const bookingOn = bookingEnabled((n) => Deno.env.get(n));
    const inbound = bookingOn ? parseInboundMessages(payload) : [];
    if (!updates.length && !stops.length && !inbound.length) return text("ok");

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    for (const stop of stops) await optOut(supabase, stop.phone, "keyword", stop.at);
    const otpTemplate = readOtpWhatsAppConfig()?.templateName ?? DEFAULT_OTP_TEMPLATE_NAME;
    const twilio = readTwilioConfig();
    let otpSmsFailed = false;
    for (const u of updates) {
      const row = await loadTrackedMessage(supabase, u.waMessageId);
      if (!row) continue; // not one of ours (or not logged yet)
      if (u.status === "failed" && u.errorCode === META_MARKETING_STOPPED && row.phone) {
        await optOut(supabase, row.phone, "meta_131050", u.at || new Date().toISOString());
      }
      const next = nextStatus(row.status, u.status);
      if (!next) continue;
      const at = u.at || new Date().toISOString();
      const patch: Record<string, unknown> = { status: next, updated_at: new Date().toISOString() };
      if (next === "sent") patch.sent_at = at;
      if (next === "delivered") patch.delivered_at = at;
      if (next === "read") patch.read_at = at;
      if (next === "failed") {
        patch.failed_at = at;
        patch.error = u.error || "failed (no detail from Meta)";
      }
      const { error } = await supabase.from("whatsapp_messages").update(patch).eq("id", row.id);
      if (error) console.error("[whatsapp-webhook] update failed:", error.message);
      if (next === "failed") {
        const fallback = await deliverOtpSmsFallback(supabase, row, {
          templateName: otpTemplate,
          sendSms: (to, body) => {
            if (!twilio) return Promise.resolve({ ok: false, status: 0, error: "twilio_unconfigured", raw: "" });
            return sendTwilioSMS({ ...twilio, toNumber: to, body });
          },
        });
        if (fallback === "failed") otpSmsFailed = true;
      }
    }
    if (inbound.length) {
      // Runs after the existing handling and never changes its result: errors are logged only.
      try {
        const senderConfig = readReplySenderConfig((n) => Deno.env.get(n));
        if (!senderConfig) {
          console.error("[whatsapp-webhook] booking: WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID missing");
        } else {
          const runtime = (globalThis as any).EdgeRuntime;
          await handleBookingMessages(payload, {
            supabase,
            send: makeReplySender(senderConfig),
            typing: makeTyping(senderConfig),
            uploadImage: makeImageUploader(senderConfig),
            renderTicket: ({ id, ...ticket }) => renderTicketPng({ ...ticket, qr: qrMatrix(chatTicketQrPayload(id)) }),
            background: typeof runtime?.waitUntil === "function" ? (job) => runtime.waitUntil(job) : undefined,
            supabaseUrl: Deno.env.get("SUPABASE_URL")!,
            serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
          });
        }
      } catch (err) {
        console.error("[whatsapp-webhook] booking failed:", err instanceof Error ? err.message : err);
      }
    }
    if (otpSmsFailed) return text("otp sms fallback failed", 500);
    return text("ok");
  } catch (err) {
    console.error("[whatsapp-webhook] error:", err instanceof Error ? err.message : err);
    return text("error", 500);
  }
});
