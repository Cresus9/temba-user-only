/**
 * send-otp core. WhatsApp (AUTHENTICATION template temba_code_v1, language fr) is the
 * primary channel. Twilio SMS is the fallback, in the same request, when WhatsApp is
 * off, unconfigured, or the Cloud API rejects the send. A later "failed" webhook
 * (131026 and the rest) is handled by whatsapp-webhook, not here.
 *
 * Body: { phone, channel?: "auto" | "sms" }. Missing channel means "auto".
 * Success: { success: true, message, phone, channel: "whatsapp" | "sms" }.
 */
import { gateAllows, sendOtpTemplate, type OtpWhatsAppConfig, type SendGate, DEFAULT_OTP_TEMPLATE_NAME } from "../_shared/whatsappCloud.ts";
import { countRecentOtpSms, otpSmsBody, sendTwilioSMS, type TwilioConfig } from "../_shared/otpSms.ts";
import { toWaId } from "../_shared/whatsappPhone.ts";

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 5;
const DEFAULT_MAX_ATTEMPTS = 5;

const MSG = {
  server: "Une erreur est survenue. Veuillez réessayer dans un instant.",
  missingPhone: "Veuillez saisir votre numéro de téléphone.",
  badPhone: "Le numéro de téléphone n'est pas valide.",
  badBody: "Requête invalide. Veuillez réessayer.",
  badChannel: "Canal d'envoi invalide. Veuillez réessayer.",
  storage: "Erreur de stockage du code. Veuillez réessayer dans un instant.",
  smsFailed: "Échec de l'envoi du code. Veuillez réessayer dans un instant.",
  smsConfig: "Le service SMS est momentanément indisponible. Veuillez réessayer plus tard.",
  sentWhatsApp: "Code envoyé sur WhatsApp.",
  sentSms: "Code envoyé par SMS.",
  cooldown: (s: number) =>
    `Veuillez patienter ${s} seconde${s > 1 ? "s" : ""} avant de demander un nouveau code.`,
  locked: (m: number) =>
    `Trop de tentatives. Veuillez réessayer dans ${m} minute${m > 1 ? "s" : ""}.`,
  hourlyCap: "Vous avez demandé trop de codes. Veuillez réessayer dans une heure.",
};

const WEST_AFRICA_CODES = ["226", "225", "233", "221", "223", "227", "228", "229"];

export function normalizePhone(input: string): string {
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

export type OtpChannel = "auto" | "sms";

export type OtpExisting = {
  created_at: string;
  expires_at: string;
  verified: boolean | null;
  attempts: number | null;
  max_attempts: number | null;
};

export type SendOtpDb = {
  readOtp(phone: string): Promise<{ data: OtpExisting | null; error: string | null }>;
  saveOtp(row: {
    phone: string;
    code: string;
    expires_at: string;
    verified: boolean;
    attempts: number;
    created_at: string;
    updated_at: string;
  }): Promise<{ error: string | null }>;
  rewindCooldown(phone: string, createdAtIso: string): Promise<void>;
  logWhatsApp(row: Record<string, unknown>): Promise<void>;
};

export type SendOtpDeps = {
  db: SendOtpDb;
  twilio: TwilioConfig | null;
  whatsapp: OtpWhatsAppConfig | null;
  gate: SendGate;
  fetchFn?: typeof fetch;
  now?: () => Date;
  generateCode?: () => string;
};

export type SendOtpResult = { status: number; body: Record<string, unknown> };

function parseChannel(raw: unknown): OtpChannel | "invalid" | "missing" {
  if (raw == null || raw === "") return "missing";
  if (raw === "auto" || raw === "sms") return raw;
  return "invalid";
}

async function logWhatsApp(deps: SendOtpDeps, row: Record<string, unknown>) {
  try {
    await deps.db.logWhatsApp(row);
  } catch (e) {
    console.error("send-otp whatsapp log failed:", e instanceof Error ? e.message : String(e));
  }
}

export async function handleSendOtp(rawBody: unknown, deps: SendOtpDeps): Promise<SendOtpResult> {
  try {
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return { status: 400, body: { success: false, error: MSG.badBody } };
    }
    const body = rawBody as { phone?: unknown; channel?: unknown };
    const channel = parseChannel(body.channel);
    if (channel === "invalid") {
      return { status: 400, body: { success: false, error: MSG.badChannel } };
    }
    const requested: OtpChannel = channel === "sms" ? "sms" : "auto";

    const phone = typeof body.phone === "string" ? body.phone : "";
    if (!phone) return { status: 400, body: { success: false, error: MSG.missingPhone } };

    const normalizedPhone = normalizePhone(phone);
    if (!isValidE164(normalizedPhone)) {
      return { status: 400, body: { success: false, error: MSG.badPhone } };
    }

    if (requested === "sms" && !deps.twilio) {
      return { status: 500, body: { success: false, error: MSG.smsConfig } };
    }
    if (requested === "auto" && !deps.whatsapp && !deps.twilio) {
      return { status: 500, body: { success: false, error: MSG.smsConfig } };
    }

    const now = deps.now?.() ?? new Date();

    const { data: existing, error: readError } = await deps.db.readOtp(normalizedPhone);
    if (readError) {
      console.error("Failed to read otp_codes:", readError);
      return { status: 500, body: { success: false, error: MSG.storage } };
    }

    let carriedAttempts = 0;
    if (existing) {
      const lastSentAt = new Date(existing.created_at).getTime();
      const sinceLast = now.getTime() - lastSentAt;
      if (Number.isFinite(lastSentAt) && sinceLast >= 0 && sinceLast < RESEND_COOLDOWN_MS) {
        const wait = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - sinceLast) / 1000));
        console.log("send-otp cooldown", { phone: maskPhone(normalizedPhone), wait });
        return { status: 429, body: { success: false, error: MSG.cooldown(wait), retryAfter: wait } };
      }

      const expiresAt = new Date(existing.expires_at).getTime();
      const stillValid = Number.isFinite(expiresAt) && now.getTime() < expiresAt;
      if (stillValid && !existing.verified) {
        carriedAttempts = existing.attempts ?? 0;
        const maxAttempts = existing.max_attempts && existing.max_attempts > 0
          ? existing.max_attempts
          : DEFAULT_MAX_ATTEMPTS;
        if (carriedAttempts >= maxAttempts) {
          const minutes = Math.max(1, Math.ceil((expiresAt - now.getTime()) / 60000));
          console.log("send-otp locked", { phone: maskPhone(normalizedPhone), minutes });
          return {
            status: 429,
            body: { success: false, error: MSG.locked(minutes), retryAfter: minutes * 60 },
          };
        }
      }
    }

    if (deps.twilio) {
      const recent = await countRecentOtpSms(
        {
          accountSid: deps.twilio.accountSid,
          authToken: deps.twilio.authToken,
          toNumber: normalizedPhone,
        },
        deps.fetchFn,
      );
      if (recent !== null && recent >= MAX_SENDS_PER_HOUR) {
        console.log("send-otp hourly cap", { phone: maskPhone(normalizedPhone), recent });
        return { status: 429, body: { success: false, error: MSG.hourlyCap, retryAfter: 3600 } };
      }
    }

    const otpCode = deps.generateCode?.() ?? generateOTP();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS).toISOString();

    console.log("Generating OTP", {
      phone: maskPhone(normalizedPhone),
      countryCode: normalizedPhone.substring(0, 4),
      carriedAttempts,
      channel: requested,
    });

    const { error: otpError } = await deps.db.saveOtp({
      phone: normalizedPhone,
      code: otpCode,
      expires_at: expiresAt,
      verified: false,
      attempts: carriedAttempts,
      created_at: createdAt,
      updated_at: createdAt,
    });
    if (otpError) {
      console.error("Failed to upsert otp_codes:", otpError);
      return { status: 500, body: { success: false, error: MSG.storage } };
    }

    const campaign = `otp:${createdAt}`;
    const templateName = deps.whatsapp?.templateName || DEFAULT_OTP_TEMPLATE_NAME;

    if (requested === "auto") {
      const wa = await tryWhatsApp(deps, normalizedPhone, otpCode);
      if (wa.ok) {
        await logWhatsApp(deps, {
          kind: "otp",
          phone: normalizedPhone,
          template_name: templateName,
          campaign,
          wa_message_id: wa.wamid,
          status: "accepted",
          error: null,
          sent_at: createdAt,
          updated_at: createdAt,
        });
        console.log("OTP sent on WhatsApp", { phone: maskPhone(normalizedPhone), wamid: wa.wamid });
        return {
          status: 200,
          body: { success: true, message: MSG.sentWhatsApp, phone: normalizedPhone, channel: "whatsapp" },
        };
      }

      await logWhatsApp(deps, {
        kind: "otp",
        phone: normalizedPhone,
        template_name: templateName,
        campaign,
        status: "failed",
        error: wa.reason.slice(0, 500),
        failed_at: createdAt,
        updated_at: createdAt,
      });
      console.log("WhatsApp OTP skipped, falling back to SMS", {
        phone: maskPhone(normalizedPhone),
        reason: wa.reason.slice(0, 180),
      });
    }

    if (!deps.twilio) {
      await deps.db.rewindCooldown(normalizedPhone, new Date(now.getTime() - RESEND_COOLDOWN_MS).toISOString());
      return { status: 502, body: { success: false, error: MSG.smsConfig } };
    }

    const sms = await sendTwilioSMS(
      {
        ...deps.twilio,
        toNumber: normalizedPhone,
        body: otpSmsBody(otpCode),
      },
      deps.fetchFn,
    );
    if (!sms.ok) {
      await deps.db.rewindCooldown(normalizedPhone, new Date(now.getTime() - RESEND_COOLDOWN_MS).toISOString());
      console.error("Twilio send failed", {
        status: sms.status,
        error: sms.error,
        rawSnippet: sms.raw.slice(0, 400),
        phone: maskPhone(normalizedPhone),
      });
      return {
        status: 502,
        body: { success: false, error: sms.error || MSG.smsFailed, providerStatus: sms.status },
      };
    }

    console.log("SMS sent successfully", { sid: sms.sid, phone: maskPhone(normalizedPhone) });
    return {
      status: 200,
      body: { success: true, message: MSG.sentSms, phone: normalizedPhone, channel: "sms" },
    };
  } catch (error) {
    console.error("send-otp unexpected error:", error instanceof Error ? error.message : String(error));
    return { status: 500, body: { success: false, error: MSG.server } };
  }
}

async function tryWhatsApp(
  deps: SendOtpDeps,
  phone: string,
  code: string,
): Promise<{ ok: true; wamid: string } | { ok: false; reason: string }> {
  if (!deps.whatsapp) return { ok: false, reason: "whatsapp_unconfigured" };
  if (!gateAllows(deps.gate, phone)) return { ok: false, reason: "whatsapp_disabled" };
  try {
    const wamid = await sendOtpTemplate(deps.whatsapp, { to: toWaId(phone), code }, deps.fetchFn);
    return { ok: true, wamid };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
