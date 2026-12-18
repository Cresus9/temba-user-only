/**
 * When Meta accepts an OTP template then reports it failed (131026 "not on WhatsApp",
 * 131047, 131049, or any other failed status), send the same stored code by Twilio SMS.
 * The claim is sms_fallback_at IS NULL, so a duplicate webhook cannot send a second SMS.
 */
import { DEFAULT_OTP_TEMPLATE_NAME } from "./whatsappCloud.ts";
import { otpSmsBody, type SmsSendResult } from "./otpSms.ts";

export type OtpMessageRow = {
  id: string;
  phone?: string | null;
  kind?: string | null;
  template_name?: string | null;
  campaign?: string | null;
  sms_fallback_at?: string | null;
};

type OtpCodeRow = {
  code: string;
  expires_at: string;
  verified: boolean | null;
  created_at: string;
};

export type OtpFallbackDb = {
  from: (table: string) => any;
};

const GENERATION_TOLERANCE_MS = 2000;

/** kind otp, or the AUTHENTICATION template name (default temba_code_v1). Ticket/promo rows are not OTP. */
export function isOtpWhatsAppMessage(
  row: { kind?: string | null; template_name?: string | null },
  templateName = DEFAULT_OTP_TEMPLATE_NAME,
): boolean {
  if (row.kind === "otp") return true;
  const name = String(row.template_name || "").trim();
  if (!name) return false;
  return name === templateName || name === DEFAULT_OTP_TEMPLATE_NAME;
}

/** campaign "otp:<created_at>" binds the WhatsApp row to that otp_codes generation. */
export function sameOtpGeneration(campaign: string | null | undefined, createdAt: string): boolean {
  const raw = String(campaign || "");
  if (!raw.startsWith("otp:")) return !raw;
  const stamp = Date.parse(raw.slice(4));
  const created = Date.parse(createdAt);
  if (!Number.isFinite(stamp) || !Number.isFinite(created)) return false;
  return Math.abs(stamp - created) < GENERATION_TOLERANCE_MS;
}

function deliverable(otp: OtpCodeRow | null, campaign: string | null | undefined, now: Date): otp is OtpCodeRow {
  if (!otp || otp.verified) return false;
  if (!/^\d{6}$/.test(String(otp.code || ""))) return false;
  const exp = Date.parse(otp.expires_at);
  if (!Number.isFinite(exp) || exp <= now.getTime()) return false;
  return sameOtpGeneration(campaign, otp.created_at);
}

export type OtpFallbackResult = "sent" | "skipped" | "failed";

/**
 * Send the current unexpired OTP by SMS once.
 * "failed" means Twilio did not accept the SMS and the claim was released (safe to retry).
 * "skipped" means this message should not send an SMS (not an OTP, already sent, code dead).
 */
export async function deliverOtpSmsFallback(
  db: OtpFallbackDb,
  message: OtpMessageRow,
  deps: {
    now?: () => Date;
    templateName?: string;
    sendSms: (to: string, body: string) => Promise<SmsSendResult>;
  },
): Promise<OtpFallbackResult> {
  if (!message?.id || !message.phone) return "skipped";
  if (!isOtpWhatsAppMessage(message, deps.templateName)) return "skipped";
  if (message.sms_fallback_at) return "skipped";

  const now = deps.now?.() ?? new Date();
  const { data: otp, error: otpError } = await db
    .from("otp_codes")
    .select("code, expires_at, verified, created_at")
    .eq("phone", message.phone)
    .maybeSingle();
  if (otpError) {
    console.error("[otp-sms-fallback] otp read failed:", otpError.message);
    return "failed";
  }
  if (!deliverable(otp as OtpCodeRow | null, message.campaign, now)) return "skipped";

  const claimedAt = now.toISOString();
  const { data: claimed, error: claimError } = await db
    .from("whatsapp_messages")
    .update({ sms_fallback_at: claimedAt, updated_at: claimedAt })
    .eq("id", message.id)
    .is("sms_fallback_at", null)
    .select("id");
  if (claimError) {
    console.error("[otp-sms-fallback] claim failed:", claimError.message);
    return "skipped";
  }
  if (!Array.isArray(claimed) || claimed.length === 0) return "skipped";

  let result: SmsSendResult;
  try {
    result = await deps.sendSms(message.phone, otpSmsBody((otp as OtpCodeRow).code));
  } catch (e) {
    result = { ok: false, status: 0, error: e instanceof Error ? e.message : "sms error", raw: "" };
  }
  if (result.ok) return "sent";

  await db
    .from("whatsapp_messages")
    .update({ sms_fallback_at: null, updated_at: new Date().toISOString() })
    .eq("id", message.id)
    .eq("sms_fallback_at", claimedAt);
  console.error("[otp-sms-fallback] sms failed", { status: result.status, error: result.error });
  return "failed";
}
