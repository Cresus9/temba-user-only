// supabase/functions/reset-password-phone/index.ts
//
// Resets the password of a phone-login account (auth email "<digits>@temba.temp")
// after checking the SMS code stored in public.otp_codes by send-otp.
//
// Accepted bodies (both styles, so every client works):
//   { phone, newPassword,  otpCode  }   tembas.com, mobile app
//   { phone, new_password, otp_code }   organizer / admin portal (older builds)
//
// Security rules:
//   - the SMS code is ALWAYS required (no "already verified" shortcut);
//   - expired codes are refused;
//   - every wrong guess increments otp_codes.attempts; after max_attempts (5) the code is locked;
//   - the otp_codes row is deleted after a successful reset so the code cannot be reused.
//
// Logs contain field NAMES and step outcomes only, never codes, passwords or full phone numbers.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MSG = {
  missing: "Veuillez saisir votre numéro, le code reçu par SMS et un nouveau mot de passe.",
  shortPassword: "Votre mot de passe doit contenir au moins 8 caractères.",
  badPhone: "Le numéro de téléphone n'est pas valide.",
  expired: "Ce code a expiré. Veuillez demander un nouveau code.",
  wrongCode: "Code incorrect. Veuillez réessayer.",
  tooMany: "Trop de tentatives. Veuillez demander un nouveau code.",
  noAccount: "Aucun compte Temba n'est associé à ce numéro.",
  server: "Une erreur est survenue. Veuillez réessayer dans un instant.",
  success: "Votre mot de passe a été réinitialisé.",
};

const DEFAULT_MAX_ATTEMPTS = 5;
const LIST_USERS_PAGE_SIZE = 1000;
const LIST_USERS_MAX_PAGES = 50;

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const fail = (error: string, status: number) => json({ success: false, error }, status);

// Same normalization as the live reset-password-phone / verify-otp (E.164, default +226).
function normalizePhone(phone: string): string {
  if (!phone) return phone;
  let cleaned = phone.replace(/[^\d+]/g, "");
  if (!cleaned.startsWith("+")) {
    cleaned = cleaned.replace(/^0+/, "");
    cleaned = cleaned.startsWith("226") ? "+" + cleaned : "+226" + cleaned;
  }
  return cleaned;
}

const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 4)}…${p.slice(-2)}` : "…");

const asTrimmedString = (v: unknown): string =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v).trim() : "";

interface OtpRow {
  id: string;
  phone: string;
  code: string;
  expires_at: string;
  verified: boolean;
  attempts: number;
  max_attempts: number | null;
}

/** Find the auth user for "<digits>@temba.temp" without scanning only the first 50 users. */
async function findUserIdByTempEmail(
  supabase: SupabaseClient,
  tempEmail: string,
): Promise<{ userId: string | null; error: boolean }> {
  // 1) profiles.email mirrors the auth email for phone users (indexed).
  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("user_id")
    .eq("email", tempEmail)
    .not("user_id", "is", null)
    .limit(5);

  if (profileError) {
    console.error("[reset-password-phone] profiles lookup failed:", profileError.message);
  }

  for (const row of profiles ?? []) {
    const candidate = (row as { user_id: string | null }).user_id;
    if (!candidate) continue;
    try {
      const { data, error } = await supabase.auth.admin.getUserById(candidate);
      if (error) {
        console.error("[reset-password-phone] getUserById failed:", error.message);
        continue;
      }
      if (data?.user?.email?.toLowerCase() === tempEmail) {
        return { userId: data.user.id, error: false };
      }
    } catch (e) {
      console.error("[reset-password-phone] getUserById threw:", e instanceof Error ? e.message : String(e));
    }
  }

  // 2) Fallback: page through every auth user (1000 per page).
  console.log("[reset-password-phone] profile lookup gave no match, paging auth users");
  for (let page = 1; page <= LIST_USERS_MAX_PAGES; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: LIST_USERS_PAGE_SIZE });
    if (error) {
      console.error("[reset-password-phone] listUsers failed:", error.message);
      return { userId: null, error: true };
    }
    const users = data?.users ?? [];
    const match = users.find((u) => u.email?.toLowerCase() === tempEmail);
    if (match) return { userId: match.id, error: false };
    if (users.length < LIST_USERS_PAGE_SIZE) break;
  }
  return { userId: null, error: false };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return fail(MSG.server, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("[reset-password-phone] missing Supabase env vars");
      return fail(MSG.server, 500);
    }
    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    let body: Record<string, unknown> = {};
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      console.log("[reset-password-phone] body is not valid JSON");
      return fail(MSG.missing, 400);
    }

    // Field names only, never values.
    console.log("[reset-password-phone] received fields:", Object.keys(body).join(",") || "(none)");

    const phone = asTrimmedString(body.phone);
    const newPasswordRaw = body.newPassword ?? body.new_password;
    const newPassword = typeof newPasswordRaw === "string" ? newPasswordRaw : "";
    const otpCode = asTrimmedString(body.otpCode ?? body.otp_code);

    if (!phone || !newPassword || !otpCode) {
      console.log("[reset-password-phone] rejected: missing", {
        phone: !!phone,
        password: !!newPassword,
        code: !!otpCode,
      });
      return fail(MSG.missing, 400);
    }

    if (newPassword.length < 8) {
      return fail(MSG.shortPassword, 400);
    }

    const normalizedPhone = normalizePhone(phone);
    if (!/^\+\d{7,15}$/.test(normalizedPhone)) {
      return fail(MSG.badPhone, 400);
    }

    // --- Step 1: check the SMS code (one row per phone: unique index otp_codes_phone_key) ---
    const { data: otpData, error: otpError } = await supabase
      .from("otp_codes")
      .select("id, phone, code, expires_at, verified, attempts, max_attempts")
      .eq("phone", normalizedPhone)
      .maybeSingle();

    if (otpError) {
      console.error("[reset-password-phone] otp_codes read failed:", otpError.message);
      return fail(MSG.server, 500);
    }
    if (!otpData) {
      console.log("[reset-password-phone] no code on file for", maskPhone(normalizedPhone));
      return fail(MSG.expired, 400);
    }

    const otp = otpData as OtpRow;
    if (Date.now() > new Date(otp.expires_at).getTime()) {
      console.log("[reset-password-phone] code expired for", maskPhone(normalizedPhone));
      return fail(MSG.expired, 400);
    }

    // verify-otp also counts its own successful check in `attempts`, so a verified row
    // has one "good" attempt that must not count against the limit.
    const maxAttempts = otp.max_attempts && otp.max_attempts > 0 ? otp.max_attempts : DEFAULT_MAX_ATTEMPTS;
    const attempts = otp.attempts ?? 0;
    const failedAttempts = otp.verified ? Math.max(0, attempts - 1) : attempts;
    if (failedAttempts >= maxAttempts) {
      console.log("[reset-password-phone] too many attempts for", maskPhone(normalizedPhone));
      return fail(MSG.tooMany, 429);
    }

    if (otp.code !== otpCode) {
      const { error: incError } = await supabase
        .from("otp_codes")
        .update({ attempts: attempts + 1, updated_at: new Date().toISOString() })
        .eq("id", otp.id);
      if (incError) {
        console.error("[reset-password-phone] attempts update failed:", incError.message);
      }
      console.log("[reset-password-phone] wrong code for", maskPhone(normalizedPhone));
      return failedAttempts + 1 >= maxAttempts ? fail(MSG.tooMany, 429) : fail(MSG.wrongCode, 400);
    }

    // --- Step 2: find the account ---
    const tempEmail = `${normalizedPhone.replace(/[^0-9]/g, "")}@temba.temp`;
    const { userId, error: lookupError } = await findUserIdByTempEmail(supabase, tempEmail);
    if (lookupError) return fail(MSG.server, 500);
    if (!userId) {
      console.log("[reset-password-phone] no account for", maskPhone(normalizedPhone));
      return fail(MSG.noAccount, 404);
    }

    // --- Step 3: update the password ---
    const { error: updateError } = await supabase.auth.admin.updateUserById(userId, {
      password: newPassword,
    });
    if (updateError) {
      console.error("[reset-password-phone] updateUserById failed:", updateError.message);
      return fail(MSG.server, 500);
    }

    // --- Step 4: burn the code ---
    const { error: deleteError } = await supabase.from("otp_codes").delete().eq("id", otp.id);
    if (deleteError) {
      console.error("[reset-password-phone] otp_codes delete failed:", deleteError.message);
    }

    console.log("[reset-password-phone] password reset for user", userId);
    return json({ success: true, message: MSG.success });
  } catch (error) {
    console.error(
      "[reset-password-phone] unexpected error:",
      error instanceof Error ? error.message : String(error),
    );
    return fail(MSG.server, 500);
  }
});
