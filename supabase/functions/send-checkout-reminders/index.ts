// deno-lint-ignore-file no-explicit-any
/**
 * send-checkout-reminders
 *
 * Abandoned-checkout reminder (ONE per order, max ONE per buyer per 24 h). Called every 15 min by pg_cron
 * (job send-checkout-reminders-every-15-min) with the x-worker-secret header (same secret as notification-worker).
 *
 *   POST {}                              run (cron). Does nothing while both channels are OFF in notification_settings.
 *   POST { "preview": true }             admin/curl preview: ignores the OFF switches, NEVER sends or logs, returns the list.
 *   POST { "dry_run": true }             forces dry run for this call (can only make it safer, never riskier).
 *   POST { "action": "unsubscribe", e, s }   public: opt an address out (HMAC-signed link, no login).
 *   POST/GET ?action=unsubscribe&e=..&s=..   same, for the RFC 8058 one-click List-Unsubscribe header.
 *
 * Settings (public.notification_settings): checkout_reminder_email_enabled, checkout_reminder_push_enabled,
 * checkout_reminder_dry_run (default true), checkout_reminder_min_minutes (30), checkout_reminder_max_minutes (90),
 * checkout_reminder_max_per_run (50). Selection happens in SQL: public.checkout_reminder_candidates().
 *
 * Secrets used: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, NOTIF_WORKER_SECRET (already set for notification-worker;
 * it also signs unsubscribe links), RESEND_API_KEY, and for push ONESIGNAL_APP_ID + ONESIGNAL_REST_API_KEY.
 *
 * Deploy only with Thierry's approval (never via deploy:functions:paris).
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { EMAIL_FROM } from "../_shared/email.ts";
import {
  type Candidate,
  type Channel,
  type Planned,
  emailHtml,
  emailSubject,
  emailText,
  eventPath,
  maskEmail,
  parseConfig,
  planReminders,
  pushCopy,
  reminderUrl,
  unsubscribeLinks,
  verifyUnsub,
  b64urlDecode,
} from "../_shared/checkoutReminder.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-worker-secret",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function timingSafeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function sendEmail(p: Planned, secret: string): Promise<{ ok: boolean; id?: string; error?: string }> {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) return { ok: false, error: "resend_not_configured" };
  const url = reminderUrl(p.candidate, "email");
  const links = await unsubscribeLinks(p.to!, secret);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", "Idempotency-Key": "checkout-reminder-" + p.order_id },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [p.to],
      subject: emailSubject(p.candidate),
      html: emailHtml(p.candidate, url, links.page),
      text: emailText(p.candidate, url, links.page),
      headers: {
        "List-Unsubscribe": "<" + links.oneClick + ">",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: "resend_" + res.status + ":" + JSON.stringify(body).slice(0, 200) };
  return { ok: true, id: body?.id };
}

async function sendPush(p: Planned): Promise<{ ok: boolean; id?: string; error?: string }> {
  const appId = Deno.env.get("ONESIGNAL_APP_ID");
  const key = Deno.env.get("ONESIGNAL_REST_API_KEY");
  if (!appId || !key || !p.user_id) return { ok: false, error: "onesignal_not_configured" };
  const copy = pushCopy(p.candidate);
  const path = eventPath(p.candidate);
  const res = await fetch("https://api.onesignal.com/notifications?c=push", {
    method: "POST",
    headers: { Authorization: "Key " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: appId,
      target_channel: "push",
      include_aliases: { external_id: [p.user_id] },
      headings: { fr: copy.title, en: copy.title },
      contents: { fr: copy.message, en: copy.message },
      web_url: reminderUrl(p.candidate, "push"),
      idempotency_key: p.order_id,
      data: { kind: "abandoned_checkout_reminder", action_url: path, route: path, order_id: p.order_id, event_id: p.event_id },
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: "onesignal_" + res.status + ":" + JSON.stringify(body).slice(0, 200) };
  // OneSignal answers 200 with no id (and an errors field) when no subscribed device was reached.
  if (!body?.id) return { ok: false, error: "onesignal_no_recipient:" + JSON.stringify(body?.errors ?? {}).slice(0, 200) };
  return { ok: true, id: body.id };
}

/** WhatsApp hook: intentionally not implemented. Needs the dedicated number + approved template (never Thierry's personal number). */
// async function sendWhatsApp(_p: Planned) { return { ok: false, error: "whatsapp_not_configured" }; }

async function handleUnsubscribe(supabase: any, email: string, sig: string, secret: string) {
  const clean = (email || "").trim().toLowerCase();
  if (!clean.includes("@") || !(await verifyUnsub(clean, sig, secret))) return json({ status: "invalid" }, 400);
  const { error } = await supabase.from("checkout_reminder_optouts").upsert({ email: clean }, { onConflict: "email" });
  if (error) {
    console.error("[send-checkout-reminders] optout failed", error.message);
    return json({ status: "error" }, 500);
  }
  return json({ status: "unsubscribed" });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  const secret = Deno.env.get("NOTIF_WORKER_SECRET") ?? "";
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    const url = new URL(req.url);
    let body: any = {};
    if (req.method === "POST") body = await req.json().catch(() => ({}));

    // ---- public: unsubscribe (signed link) ----
    const action = body.action ?? url.searchParams.get("action");
    if (action === "unsubscribe") {
      const e = String(body.e ?? url.searchParams.get("e") ?? "");
      const s = String(body.s ?? url.searchParams.get("s") ?? "");
      let email = "";
      try { email = b64urlDecode(e); } catch { return json({ status: "invalid" }, 400); }
      return await handleUnsubscribe(supabase, email, s, secret);
    }

    // ---- run: secret only ----
    if (req.method !== "POST" || !timingSafeEqual(req.headers.get("x-worker-secret") ?? "", secret)) {
      return json({ error: "unauthorized" }, 401);
    }

    const preview = body.preview === true;
    const { data: rows, error: cfgErr } = await supabase
      .from("notification_settings")
      .select("key, value")
      .like("key", "checkout_reminder_%");
    if (cfgErr) throw cfgErr;
    const cfg = parseConfig(rows ?? []);
    if (body.dry_run === true) cfg.dryRun = true;
    if (preview) { cfg.emailEnabled = true; cfg.pushEnabled = true; cfg.dryRun = true; }

    if (!cfg.emailEnabled && !cfg.pushEnabled) return json({ status: "disabled", sent: 0 });

    const { data: cands, error: candErr } = await supabase.rpc("checkout_reminder_candidates", {
      p_min_minutes: cfg.minMinutes,
      p_max_minutes: cfg.maxMinutes,
      p_limit: 200,
    });
    if (candErr) throw candErr;

    const now = new Date();
    const plan = planReminders((cands ?? []) as Candidate[], cfg, now);

    if (cfg.dryRun) {
      // Returns what WOULD be sent. Nothing is sent, nothing is written.
      return json({
        status: "dry_run",
        preview,
        candidates: (cands ?? []).length,
        would_send: plan.send.map((p) => ({
          order_id: p.order_id,
          channel: p.channel,
          to: maskEmail(p.to),
          subject: p.channel === "email" ? emailSubject(p.candidate) : pushCopy(p.candidate).title,
          link: reminderUrl(p.candidate, p.channel === "push" ? "push" : "email"),
        })),
        skipped: plan.skipped,
      });
    }

    const results: any[] = [];
    for (const p of plan.send) {
      // Claim the order first: UNIQUE(order_id) makes a second run (or a parallel one) skip it.
      const { error: claimErr } = await supabase.from("checkout_reminder_log").insert({
        order_id: p.order_id,
        user_id: p.user_id,
        email: p.to ?? (p.candidate.email ? p.candidate.email.toLowerCase() : null),
        event_id: p.event_id,
        channel: p.channel,
        status: "sending",
      });
      if (claimErr) {
        let reclaimed = false;
        if (claimErr.code === "23505") {
          // A previous run claimed this order and stopped before recording the result (row stuck in 'sending').
          // The SQL only returns such orders again after 10 minutes; take the claim over atomically.
          const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
          const { data: taken } = await supabase.from("checkout_reminder_log")
            .update({ status: "sending", channel: p.channel, sent_at: new Date().toISOString() })
            .eq("order_id", p.order_id).eq("status", "sending").lt("sent_at", staleBefore)
            .select("order_id");
          reclaimed = Array.isArray(taken) && taken.length === 1;
        }
        if (!reclaimed) {
          results.push({ order_id: p.order_id, status: "skipped", reason: claimErr.code === "23505" ? "already_logged" : "log_failed" });
          continue;
        }
      }
      let channel: Channel = p.channel;
      let out = channel === "email" ? await sendEmail(p, secret) : channel === "push" ? await sendPush(p) : { ok: false, error: "channel_not_supported" };
      if (!out.ok && channel === "push" && cfg.emailEnabled && p.candidate.email) {
        // Push did not reach the buyer: fall back to email when email reminders are on.
        channel = "email";
        out = await sendEmail({ ...p, channel: "email", to: p.candidate.email.trim().toLowerCase() }, secret);
        if (out.ok) await supabase.from("checkout_reminder_log").update({ channel: "email", email: p.candidate.email.trim().toLowerCase() }).eq("order_id", p.order_id);
      }
      if (out.ok) {
        await supabase.from("checkout_reminder_log").update({ status: "sent", provider_id: out.id ?? null, sent_at: new Date().toISOString() }).eq("order_id", p.order_id);
        results.push({ order_id: p.order_id, channel, status: "sent" });
      } else {
        // Nothing left the building: free the order so the next run (still inside the window) can retry.
        await supabase.from("checkout_reminder_log").delete().eq("order_id", p.order_id);
        console.error("[send-checkout-reminders] send failed", p.order_id, out.error);
        results.push({ order_id: p.order_id, channel, status: "failed", error: out.error });
      }
    }
    return json({ status: "ok", candidates: (cands ?? []).length, sent: results.filter((r) => r.status === "sent").length, results, skipped: plan.skipped });
  } catch (err) {
    console.error("[send-checkout-reminders]", err);
    return json({ status: "error", error: "internal_error" }, 500);
  }
});
