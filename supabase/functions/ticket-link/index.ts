// deno-lint-ignore-file no-explicit-any
/**
 * ticket-link (verify_jwt = false: guests call it from https://tembas.com/t/<token> and the app)
 *
 * POST { token, action?: "view" | "claim" }   optional Authorization: Bearer <user JWT>
 *   view  -> see handler.ts viewTicketLink (generic { found: false } for unknown / revoked / expired)
 *   claim -> see handler.ts claimTicketLink (needs a signed-in user whose phone or e-mail matches the purchase)
 * Service role inside. Reads ticket_links, orders, tickets, ticket_types, event_dates, events,
 * ticket_transfers, guest_orders, profiles. Writes: ticket_links.open_count / last_opened_at and, for a
 * matching claim, orders.user_id + tickets.user_id. Sends nothing.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { redisIncrWithTtl, upstashEnabled } from "../_shared/upstash.ts";
import { claimTicketLink, INVALID, viewTicketLink, type Viewer } from "./handler.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-application-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  try {
    if (upstashEnabled()) {
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
      const hits = await redisIncrWithTtl(`temba:rl:ticket-link:${ip}`, 60);
      if (hits !== null && hits > 60) return json({ error: "Trop de tentatives. Réessayez dans une minute." }, 429);
    }

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      return json(INVALID, 404);
    }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });

    let viewer: Viewer = null;
    const auth = req.headers.get("authorization") || "";
    const jwt = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    if (jwt && jwt.split(".").length === 3) {
      const { data } = await supabase.auth.getUser(jwt);
      if (data?.user?.id) viewer = { id: data.user.id, email: data.user.email ?? null, phone: data.user.phone ?? null };
    }

    if (body?.action === "claim") {
      const outcome = await claimTicketLink(supabase, body?.token, viewer);
      const status = outcome.result === "unauthenticated" ? 401 : outcome.result === "invalid" ? 404 : 200;
      return json(outcome, status);
    }

    const payload = await viewTicketLink(supabase, body?.token, viewer);
    return json(payload, payload.found ? 200 : 404);
  } catch (err) {
    console.error("[ticket-link] error:", err instanceof Error ? err.message : err);
    return json({ error: "Erreur temporaire. Réessayez." }, 500);
  }
});
