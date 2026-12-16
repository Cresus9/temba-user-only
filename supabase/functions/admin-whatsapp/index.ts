// deno-lint-ignore-file no-explicit-any
/**
 * admin-whatsapp (verify_jwt = false; auth checked here): back end of the admin portal WhatsApp page.
 * Auth: service role key, or a signed-in user with profiles.role = 'ADMIN' (same check as send-whatsapp-promo).
 * Reads the service-role-only WhatsApp tables, resends a ticket message, opts marketing contacts out / in.
 * See handler.ts for the actions. Promo sending stays in send-whatsapp-promo.
 * Secrets (shared with the ticket sender): WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE_NAME,
 * WHATSAPP_SEND_ENABLED / WHATSAPP_TEST_ALLOWLIST (same kill switch).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { authorizeAdmin } from "../_shared/adminAuth.ts";
import { readSendGate, readWhatsAppConfig, sendTicketTemplate } from "../_shared/whatsappCloud.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";
import { loadTicketPackage } from "../_shared/whatsappTicketData.ts";
import { handleAdminWhatsApp } from "./handler.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, x-application-name, apikey, content-type",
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
    const input = await req.json().catch(() => ({}));
    const result = await handleAdminWhatsApp(input, {
      db,
      gate: readSendGate(undefined, (raw) => normalizeE164(raw)),
      ticketConfig: readWhatsAppConfig(),
      sendTicket: (config, ticket) => sendTicketTemplate(config, ticket),
      loadPackage: loadTicketPackage,
    });
    if ((input as any)?.action && !["messages", "campaigns", "campaign_events", "contacts"].includes((input as any).action)) {
      console.log("[admin-whatsapp]", caller.kind, (input as any).action, result.status, (result.body as any).error ?? "ok");
    }
    return json(result.body, result.status);
  } catch (err) {
    console.error("[admin-whatsapp] error:", err instanceof Error ? err.message : err);
    return json({ error: "internal error" }, 500);
  }
});
