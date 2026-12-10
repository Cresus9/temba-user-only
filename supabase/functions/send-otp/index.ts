// supabase/functions/send-otp/index.ts
//
// Based on the LIVE send-otp (v32, deployed 2026-05-07), which differed from the old repo copy.
// Changes vs live:
//   - 60-second cooldown between two codes for the same phone (uses otp_codes.created_at);
//   - attempts are NOT reset on resend while the previous code is still valid and unused,
//     and no new code is sent while that code is locked (attempts >= max_attempts);
//   - at most 5 OTP SMS per phone per rolling hour, counted from Twilio's own message log
//     (no new DB column needed; fails open if Twilio's list API is slow or unavailable);
//   - crypto-strength 6-digit codes;
//   - French error messages; logs mask the phone number.
// Table used: public.otp_codes (id, phone UNIQUE, code, expires_at, verified, attempts,
// max_attempts, created_at, updated_at). No schema change.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 5;
const DEFAULT_MAX_ATTEMPTS = 5;
const SMS_PREFIX = "Votre code de vérification Temba est";

const MSG = {
  server: "Une erreur est survenue. Veuillez réessayer dans un instant.",
  missingPhone: "Veuillez saisir votre numéro de téléphone.",
  badPhone: "Le numéro de téléphone n'est pas valide.",
  badBody: "Requête invalide. Veuillez réessayer.",
  storage: "Erreur de stockage du code. Veuillez réessayer dans un instant.",
  smsFailed: "Échec de l'envoi du SMS. Veuillez réessayer dans un instant.",
  smsConfig: "Le service SMS est momentanément indisponible. Veuillez réessayer plus tard.",
  cooldown: (s: number) =>
    `Veuillez patienter ${s} seconde${s > 1 ? "s" : ""} avant de demander un nouveau code.`,
  locked: (m: number) =>
    `Trop de tentatives. Veuillez réessayer dans ${m} minute${m > 1 ? "s" : ""}.`,
  hourlyCap: "Vous avez demandé trop de codes. Veuillez réessayer dans une heure.",
};

const WEST_AFRICA_CODES = ["226", "225", "233", "221", "223", "227", "228", "229"];

function normalizePhone(input: string): string {
  if (!input) return input;
  let cleaned = input.replace(/[^\d+]/g, "");
  if (cleaned.startsWith("+")) return cleaned;
  cleaned = cleaned.replace(/^0+/, "");

  if (cleaned.length === 8) return `+226${cleaned}`;
  for (const code of WEST_AFRICA_CODES) {
    if (cleaned.startsWith(code) && cleaned.length >= 10 && cleaned.length <= 13) {
      return `+${cleaned}`;
    }
  }
  if (cleaned.length >= 7 && cleaned.length <= 10) return `+226${cleaned}`;
  return `+${cleaned}`;
}

const isValidE164 = (phone: string) => /^\+\d{7,15}$/.test(phone);
const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 4)}…${p.slice(-2)}` : "…");

function generateOTP(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (100000 + (buf[0] % 900000)).toString();
}

interface TwilioErrorBody {
  code?: number;
  message?: string;
  more_info?: string;
  status?: number;
}

function mapTwilioError(err: TwilioErrorBody | null, fallback: string): string {
  if (!err) return fallback;
  switch (err.code) {
    case 21211:
      return "Numéro de téléphone invalide. Vérifiez et réessayez.";
    case 21408:
      return "Permission refusée : SMS international désactivé pour ce pays.";
    case 21608:
    case 21614:
      return "Service SMS indisponible pour ce numéro.";
    case 30003:
    case 30005:
      return "Le téléphone est éteint ou injoignable.";
    case 30006:
      return "Le numéro ne peut pas recevoir de SMS.";
    default:
      return fallback;
  }
}

async function sendTwilioSMS(opts: {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  toNumber: string;
  body: string;
}): Promise<{ ok: true; sid: string } | { ok: false; status: number; error: string; raw: string }> {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${opts.accountSid}/Messages.json`;
  const form = new URLSearchParams();
  form.append("To", opts.toNumber);
  form.append("From", opts.fromNumber);
  form.append("Body", opts.body);

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${opts.accountSid}:${opts.authToken}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "temba-otp/1.0 (Supabase Edge)",
      Accept: "application/json",
    },
    body: form.toString(),
  });

  const raw = await res.text();

  if (!res.ok) {
    let parsed: TwilioErrorBody | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    return {
      ok: false,
      status: res.status,
      error: mapTwilioError(parsed, MSG.smsFailed),
      raw,
    };
  }

  try {
    const data = JSON.parse(raw);
    return { ok: true, sid: data.sid };
  } catch {
    return { ok: true, sid: "unknown" };
  }
}

/**
 * Number of Temba OTP SMS sent to `toNumber` in the last hour, read from Twilio's message log.
 * Returns null when the count is unavailable (we then fail open and rely on the 60 s cooldown).
 */
async function countRecentOtpSms(opts: {
  accountSid: string;
  authToken: string;
  toNumber: string;
}): Promise<number | null> {
  const since = Date.now() - 60 * 60 * 1000;
  const sinceDay = new Date(since).toISOString().slice(0, 10); // Twilio filters by UTC day only
  const params = new URLSearchParams({ To: opts.toNumber, "DateSent>": sinceDay, PageSize: "50" });
  const url = `https://api.twilio.com/2010-04-01/Accounts/${opts.accountSid}/Messages.json?${params}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Basic ${btoa(`${opts.accountSid}:${opts.authToken}`)}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn("Twilio message count unavailable", { status: res.status });
      return null;
    }
    const data = await res.json() as {
      messages?: Array<{ body?: string; date_created?: string; direction?: string }>;
    };
    return (data.messages ?? []).filter((m) => {
      if (!m.body?.startsWith(SMS_PREFIX)) return false;
      if (m.direction && !m.direction.startsWith("outbound")) return false;
      const created = m.date_created ? Date.parse(m.date_created) : NaN;
      return Number.isFinite(created) && created >= since;
    }).length;
  } catch (e) {
    console.warn("Twilio message count failed", e instanceof Error ? e.name : "error");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ success: false, error: MSG.server }, 405);
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const TWILIO_ACCOUNT_SID = Deno.env.get("TWILIO_ACCOUNT_SID");
    const TWILIO_AUTH_TOKEN = Deno.env.get("TWILIO_AUTH_TOKEN");
    const TWILIO_PHONE_NUMBER = Deno.env.get("TWILIO_PHONE_NUMBER");

    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
      console.error("Missing Supabase env vars");
      return json({ success: false, error: MSG.server }, 500);
    }
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_PHONE_NUMBER) {
      console.error("Missing Twilio env vars");
      return json({ success: false, error: MSG.smsConfig }, 500);
    }

    let body: { phone?: string };
    try {
      body = await req.json();
    } catch {
      return json({ success: false, error: MSG.badBody }, 400);
    }
    const phone = typeof body?.phone === "string" ? body.phone : "";
    if (!phone) {
      return json({ success: false, error: MSG.missingPhone }, 400);
    }

    const normalizedPhone = normalizePhone(phone);
    if (!isValidE164(normalizedPhone)) {
      return json({ success: false, error: MSG.badPhone }, 400);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const now = new Date();

    // --- Rate limits based on the existing row (one row per phone) ---
    const { data: existing, error: readError } = await supabase
      .from("otp_codes")
      .select("created_at, expires_at, verified, attempts, max_attempts")
      .eq("phone", normalizedPhone)
      .maybeSingle();

    if (readError) {
      console.error("Failed to read otp_codes:", readError.message);
      return json({ success: false, error: MSG.storage }, 500);
    }

    let carriedAttempts = 0;
    if (existing) {
      const lastSentAt = new Date(existing.created_at).getTime();
      const sinceLast = now.getTime() - lastSentAt;
      if (Number.isFinite(lastSentAt) && sinceLast >= 0 && sinceLast < RESEND_COOLDOWN_MS) {
        const wait = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - sinceLast) / 1000));
        console.log("send-otp cooldown", { phone: maskPhone(normalizedPhone), wait });
        return json({ success: false, error: MSG.cooldown(wait), retryAfter: wait }, 429);
      }

      const expiresAt = new Date(existing.expires_at).getTime();
      const stillValid = Number.isFinite(expiresAt) && now.getTime() < expiresAt;
      if (stillValid && !existing.verified) {
        // Don't let a resend wipe the wrong-guess counter of a live code.
        carriedAttempts = existing.attempts ?? 0;
        const maxAttempts = existing.max_attempts && existing.max_attempts > 0
          ? existing.max_attempts
          : DEFAULT_MAX_ATTEMPTS;
        if (carriedAttempts >= maxAttempts) {
          const minutes = Math.max(1, Math.ceil((expiresAt - now.getTime()) / 60000));
          console.log("send-otp locked", { phone: maskPhone(normalizedPhone), minutes });
          return json(
            { success: false, error: MSG.locked(minutes), retryAfter: minutes * 60 },
            429,
          );
        }
      }
    }

    const recent = await countRecentOtpSms({
      accountSid: TWILIO_ACCOUNT_SID,
      authToken: TWILIO_AUTH_TOKEN,
      toNumber: normalizedPhone,
    });
    if (recent !== null && recent >= MAX_SENDS_PER_HOUR) {
      console.log("send-otp hourly cap", { phone: maskPhone(normalizedPhone), recent });
      return json({ success: false, error: MSG.hourlyCap, retryAfter: 3600 }, 429);
    }

    const otpCode = generateOTP();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    console.log("Generating OTP", {
      phone: maskPhone(normalizedPhone),
      countryCode: normalizedPhone.substring(0, 4),
      carriedAttempts,
    });

    const { error: otpError } = await supabase
      .from("otp_codes")
      .upsert(
        {
          phone: normalizedPhone,
          code: otpCode,
          expires_at: expiresAt.toISOString(),
          verified: false,
          attempts: carriedAttempts,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        },
        { onConflict: "phone", ignoreDuplicates: false },
      );

    if (otpError) {
      console.error("Failed to upsert otp_codes:", otpError.message);
      return json({ success: false, error: MSG.storage }, 500);
    }

    const message = `${SMS_PREFIX}: ${otpCode}. Valide 10 minutes.`;

    const result = await sendTwilioSMS({
      accountSid: TWILIO_ACCOUNT_SID,
      authToken: TWILIO_AUTH_TOKEN,
      fromNumber: TWILIO_PHONE_NUMBER,
      toNumber: normalizedPhone,
      body: message,
    });

    if (!result.ok) {
      // No SMS went out: don't make the user wait for the cooldown before retrying.
      await supabase
        .from("otp_codes")
        .update({ created_at: new Date(now.getTime() - RESEND_COOLDOWN_MS).toISOString() })
        .eq("phone", normalizedPhone);
      console.error("Twilio send failed", {
        status: result.status,
        error: result.error,
        rawSnippet: result.raw.slice(0, 400),
        phone: maskPhone(normalizedPhone),
      });
      return json(
        { success: false, error: result.error, providerStatus: result.status },
        502,
      );
    }

    console.log("SMS sent successfully", { sid: result.sid });
    return json({
      success: true,
      message: "Code envoyé par SMS.",
      phone: normalizedPhone,
    });
  } catch (error) {
    console.error(
      "send-otp unexpected error:",
      error instanceof Error ? error.message : String(error),
    );
    return json({ success: false, error: MSG.server }, 500);
  }
});
