// deno-lint-ignore-file no-explicit-any
/**
 * send-whatsapp-promo (verify_jwt = false; auth checked here): WhatsApp MARKETING message for one event,
 * template temba_promo_evenement_v2, to people who ticked the marketing box at checkout.
 *
 * Auth: service role key, or a signed-in user with profiles.role = 'ADMIN'.
 * POST { "event_id": "<uuid>", "dry_run": true, "limit": 300, "test_phone": "+226..." (optional) }
 *   test_phone restricts the run to that one opted-in number (use it for tests: the gate may be open).
 *   dry_run defaults to true: counts, rendered variables and the exact button URL, nothing sent or written.
 *   dry_run: false sends to at most `limit` (max 300) numbers; call again to continue.
 * Refuses to send unless the template is APPROVED on Meta. Same kill switch as the ticket sender:
 * WHATSAPP_SEND_ENABLED=true for everyone, otherwise only WHATSAPP_TEST_ALLOWLIST numbers.
 * Every send is logged in whatsapp_messages (kind 'promo', campaign 'event:<id>').
 *
 * Secrets: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID (shared with the ticket sender).
 * Optional: WHATSAPP_PROMO_TEMPLATE_NAME, WHATSAPP_WABA_ID, WHATSAPP_API_VERSION.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { authorizeAdmin } from "../_shared/adminAuth.ts";
import { postMessage, readSendGate } from "../_shared/whatsappCloud.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";
import { PROMO_TEMPLATE_LANG, PROMO_TEMPLATE_NAME } from "../_shared/whatsappPromo.ts";
import { runPromo } from "./handler.ts";

const DEFAULT_WABA_ID = "1461912895771075"; // Temba WhatsApp Business Account

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  try {
    const caller = await authorizeAdmin(req, db);
    if (!caller) return json({ error: "admin only" }, 403);

    const token = (Deno.env.get("WHATSAPP_TOKEN") || "").trim();
    const phoneNumberId = (Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "").trim();
    if (!token || !phoneNumberId) return json({ error: "WhatsApp is not configured" }, 503);
    const apiVersion = (Deno.env.get("WHATSAPP_API_VERSION") || "").trim() || "v23.0";
    const templateName = (Deno.env.get("WHATSAPP_PROMO_TEMPLATE_NAME") || "").trim() || PROMO_TEMPLATE_NAME;
    const wabaId = (Deno.env.get("WHATSAPP_WABA_ID") || "").trim() || DEFAULT_WABA_ID;

    const input = await req.json().catch(() => ({}));
    const result = await runPromo(input, {
      db,
      gate: readSendGate(undefined, (raw) => normalizeE164(raw)),
      templateName,
      templateStatus: async () => {
        // Retried: a single slow or failed Graph read must not block (or allow) a campaign by accident.
        const url = "https://graph.facebook.com/" + apiVersion + "/" + wabaId + "/message_templates?fields=name,status,language&name=" + encodeURIComponent(templateName);
        let last = "UNKNOWN";
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await fetch(url, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(8000) });
            const body = await res.json().catch(() => ({}));
            if (res.ok) {
              const row = (body?.data || []).find((t: any) => t?.name === templateName && t?.language === PROMO_TEMPLATE_LANG);
              return row?.status ? String(row.status) : "NOT_FOUND";
            }
            last = "UNKNOWN (HTTP " + res.status + ")";
          } catch (err) {
            last = "UNKNOWN (" + (err instanceof Error ? err.name : "error") + ")";
          }
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        }
        return last;
      },
      send: (body) => postMessage({ token, phoneNumberId, apiVersion }, body),
    });
    console.log("[send-whatsapp-promo]", caller.kind, JSON.stringify({ event: (input as any)?.event_id, dry: result.body.dry_run, status: result.status, result: result.body.result ?? null }));
    return json(result.body, result.status);
  } catch (err) {
    console.error("[send-whatsapp-promo] error:", err instanceof Error ? err.message : err);
    return json({ error: "internal error" }, 500);
  }
});
