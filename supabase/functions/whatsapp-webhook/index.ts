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
 *        No automatic reply is ever sent.
 *
 * Secrets: WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_APP_SECRET (+ the usual SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY). It only touches whatsapp_messages / whatsapp_marketing_contacts and sends nothing.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { nextStatus } from "../_shared/whatsappCloud.ts";
import { checkVerifyHandshake, parseStatusUpdates, verifyMetaSignature } from "../_shared/whatsappWebhook.ts";
import { META_MARKETING_STOPPED, parseInboundOptOuts } from "../_shared/whatsappPromo.ts";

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
    if (!updates.length && !stops.length) return text("ok");

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    for (const stop of stops) await optOut(supabase, stop.phone, "keyword", stop.at);
    for (const u of updates) {
      const { data: row } = await supabase
        .from("whatsapp_messages")
        .select("id, status, phone")
        .eq("wa_message_id", u.waMessageId)
        .maybeSingle();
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
    }
    return text("ok");
  } catch (err) {
    console.error("[whatsapp-webhook] error:", err instanceof Error ? err.message : err);
    return text("error", 500);
  }
});
