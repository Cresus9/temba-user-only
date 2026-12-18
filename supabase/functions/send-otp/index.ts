// supabase/functions/send-otp/index.ts
//
// Phone OTP. WhatsApp is primary (approved AUTHENTICATION template temba_code_v1, language fr).
// Twilio SMS is the same-request fallback when WhatsApp is disabled, unconfigured, or the
// Cloud API call fails. { phone } still works. Optional channel "auto" (default) | "sms".
// Success: { success, message, phone, channel: "whatsapp" | "sms" }.
//
// Rate limits kept from the live function: 60 s cooldown, attempts are not reset while a
// code is still valid, no new code while attempts >= max, at most 5 OTP SMS per phone per
// rolling hour counted from Twilio's message log (fail open). Crypto-strength 6-digit codes.
// otp_codes is unchanged. Outbound WhatsApp attempts are logged on whatsapp_messages
// (kind 'otp') — that needs the migration that allows kind 'otp' and sms_fallback_at.
// A failed webhook (Meta 131026 and others) sends the SMS from whatsapp-webhook.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleSendOtp } from "./handler.ts";
import { readOtpWhatsAppConfig, readSendGate } from "../_shared/whatsappCloud.ts";
import { readTwilioConfig } from "../_shared/otpSms.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const MSG_SERVER = "Une erreur est survenue. Veuillez réessayer dans un instant.";

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ success: false, error: MSG_SERVER }, 405);
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
      console.error("Missing Supabase env vars");
      return json({ success: false, error: MSG_SERVER }, 500);
    }

    let body: unknown = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const result = await handleSendOtp(body, {
      db: {
        async readOtp(phone) {
          const { data, error } = await supabase
            .from("otp_codes")
            .select("created_at, expires_at, verified, attempts, max_attempts")
            .eq("phone", phone)
            .maybeSingle();
          return { data: data ?? null, error: error?.message ?? null };
        },
        async saveOtp(row) {
          const { error } = await supabase
            .from("otp_codes")
            .upsert(row, { onConflict: "phone", ignoreDuplicates: false });
          return { error: error?.message ?? null };
        },
        async rewindCooldown(phone, createdAtIso) {
          await supabase.from("otp_codes").update({ created_at: createdAtIso }).eq("phone", phone);
        },
        async logWhatsApp(row) {
          const { error } = await supabase.from("whatsapp_messages").insert(row);
          if (error) console.error("send-otp whatsapp log failed:", error.message);
        },
      },
      twilio: readTwilioConfig(),
      whatsapp: readOtpWhatsAppConfig(),
      gate: readSendGate((name) => Deno.env.get(name), (raw) => normalizeE164(raw)),
    });

    return json(result.body, result.status);
  } catch (error) {
    console.error(
      "send-otp unexpected error:",
      error instanceof Error ? error.message : String(error),
    );
    return json({ success: false, error: MSG_SERVER }, 500);
  }
});
