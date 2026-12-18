// deno-lint-ignore-file no-explicit-any
/**
 * WhatsApp Cloud API (Meta) client for the ticket template. No Supabase, no PDF, no heavy
 * imports, so it is unit-testable. Secrets are only read from env and never logged.
 *
 * Env (Supabase function secrets):
 *   WHATSAPP_TOKEN            permanent System User token (whatsapp_business_messaging)
 *   WHATSAPP_PHONE_NUMBER_ID  the sender number's ID (not the phone number itself)
 *   WHATSAPP_TEMPLATE_NAME    approved UTILITY template name, e.g. temba_billets_v1
 *   WHATSAPP_TEMPLATE_LANG    template language code, default "fr"
 *   WHATSAPP_API_VERSION      optional, default v23.0
 *   WHATSAPP_SEND_ENABLED     "true" = send to every completed paid order with a phone (unset = off)
 *   WHATSAPP_TEST_ALLOWLIST   numbers that may receive a message while WHATSAPP_SEND_ENABLED is off
 * OTP (password reset), separate from the ticket template:
 *   WHATSAPP_OTP_TEMPLATE_NAME  approved AUTHENTICATION template, default "temba_code_v1"
 *   WHATSAPP_OTP_TEMPLATE_LANG  default "fr"
 * If the token, phone number ID or ticket template name is missing, ticket sending is off.
 * OTP sending is off when the token or phone number ID is missing (the template name has a default).
 */

export type WhatsAppConfig = {
  token: string;
  phoneNumberId: string;
  templateName: string;
  templateLang: string;
  apiVersion: string;
};

export type EnvReader = (name: string) => string | undefined;

const denoEnv: EnvReader = (name) => {
  try {
    return (globalThis as any).Deno?.env?.get(name);
  } catch {
    return undefined;
  }
};

export function readWhatsAppConfig(env: EnvReader = denoEnv): WhatsAppConfig | null {
  const token = (env("WHATSAPP_TOKEN") || "").trim();
  const phoneNumberId = (env("WHATSAPP_PHONE_NUMBER_ID") || "").trim();
  const templateName = (env("WHATSAPP_TEMPLATE_NAME") || "").trim();
  if (!token || !phoneNumberId || !templateName) return null;
  return {
    token,
    phoneNumberId,
    templateName,
    templateLang: (env("WHATSAPP_TEMPLATE_LANG") || "").trim() || "fr",
    apiVersion: (env("WHATSAPP_API_VERSION") || "").trim() || "v23.0",
  };
}

/**
 * Template parameters cannot contain new lines, tabs or 4+ spaces in a row, and must not be empty.
 */
export function cleanParam(value: unknown, max = 60, fallback = "-"): string {
  let text = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  if (text.length > max) text = `${text.slice(0, max - 1).trimEnd()}…`;
  return text || fallback;
}

export type TicketTemplateInput = {
  to: string; // digits only
  buyerName: string;
  eventTitle: string;
  dateText: string;
  ticketsPath: string; // suffix of the URL button: "t/<token>" (fallback "profile/my-tickets" | "find-tickets")
};

/**
 * Matches the APPROVED temba_billets_v1 exactly (checked on Meta, 16 Dec 2026):
 *   HEADER text "Vos billets Temba" (no variable -> no header component),
 *   BODY {{1}} first name, {{2}} event, {{3}} date,
 *   BUTTON 0: URL https://tembas.com/{{1}}.
 */
export function buildTicketTemplateBody(config: WhatsAppConfig, input: TicketTemplateInput) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "template",
    template: {
      name: config.templateName,
      language: { code: config.templateLang },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: cleanParam(input.buyerName, 40, "à vous") },
            { type: "text", text: cleanParam(input.eventTitle, 80) },
            { type: "text", text: cleanParam(input.dateText, 40) },
          ],
        },
        {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: cleanParam(input.ticketsPath, 100) }],
        },
      ],
    },
  };
}

/**
 * Kill switch. Sending to buyers needs WHATSAPP_SEND_ENABLED=true. Until then only numbers listed in
 * WHATSAPP_TEST_ALLOWLIST (comma or semicolon separated, any format: +22670123456, 70123456...) get a
 * message. Neither set = nobody gets anything.
 */
export type SendGate = { enabled: boolean; allowlist: string[] };

export function readSendGate(env: EnvReader = denoEnv, normalize: (raw: string) => string | null = (r) => r): SendGate {
  const enabled = (env("WHATSAPP_SEND_ENABLED") || "").trim().toLowerCase() === "true";
  const allowlist = (env("WHATSAPP_TEST_ALLOWLIST") || "")
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => normalize(x))
    .filter(Boolean) as string[];
  return { enabled, allowlist };
}

export function gateAllows(gate: SendGate, e164: string): boolean {
  return gate.enabled || gate.allowlist.includes(e164);
}

export type FetchLike = (input: string, init?: any) => Promise<Response>;

const TIMEOUT_MS = 10_000;

async function timedFetch(fetchFn: FetchLike, url: string, init: any): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetchFn(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Meta error -> short string without secrets (the token is only ever in the header). */
export function describeGraphError(status: number, body: any): string {
  const err = body?.error;
  if (err && (err.message || err.code)) {
    const parts = [`HTTP ${status}`];
    if (err.code != null) parts.push(`code ${err.code}`);
    if (err.error_subcode != null) parts.push(`sub ${err.error_subcode}`);
    if (err.message) parts.push(String(err.message).slice(0, 300));
    return parts.join(" · ");
  }
  return `HTTP ${status}`;
}

export class WhatsAppApiError extends Error {
  status: number;
  /** Meta error code (e.g. 131050 = the user stopped marketing messages), when Meta gave one. */
  metaCode: number | null;
  constructor(message: string, status: number, metaCode: number | null = null) {
    super(message);
    this.name = "WhatsAppApiError";
    this.status = status;
    this.metaCode = metaCode;
  }
}

/** POST a prepared message body to the Cloud API. Returns the wamid. */
export async function postMessage(
  config: Pick<WhatsAppConfig, "token" | "phoneNumberId" | "apiVersion">,
  body: unknown,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const res = await timedFetch(
    fetchFn,
    "https://graph.facebook.com/" + config.apiVersion + "/" + config.phoneNumberId + "/messages",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const json = await res.json().catch(() => ({}));
  const wamid = json?.messages?.[0]?.id;
  if (!res.ok || !wamid) {
    const code = Number(json?.error?.code);
    throw new WhatsAppApiError("send: " + describeGraphError(res.status, json), res.status, Number.isFinite(code) ? code : null);
  }
  return String(wamid);
}

/** Send the approved ticket template. Returns the wamid. */
export async function sendTicketTemplate(
  config: WhatsAppConfig,
  input: TicketTemplateInput,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  return await postMessage(config, buildTicketTemplateBody(config, input), fetchFn);
}

/**
 * Approved French AUTHENTICATION template on WABA 1461912895771075 (checked 18 Dec 2026).
 * BODY: "Votre code de vérification est *{{1}}*. Pour votre sécurité, ne le partagez pas."
 * FOOTER: "Expire dans 10 minutes." (static, so the send payload has no footer component)
 * BUTTON 0 copy code, URL
 *   https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code_expiration_minutes=10&code=otp{{1}}
 * Meta's Cloud API send for that copy-code button is sub_type "url", index "0",
 * and one text parameter equal to the OTP (the "otp" prefix lives in the template URL).
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/copy-code-button-authentication-templates
 */
export const DEFAULT_OTP_TEMPLATE_NAME = "temba_code_v1";
export const DEFAULT_OTP_TEMPLATE_LANG = "fr";

export type OtpWhatsAppConfig = {
  token: string;
  phoneNumberId: string;
  templateName: string;
  templateLang: string;
  apiVersion: string;
};

/** Token + phone number ID required. Template name defaults to temba_code_v1, language to fr. */
export function readOtpWhatsAppConfig(env: EnvReader = denoEnv): OtpWhatsAppConfig | null {
  const token = (env("WHATSAPP_TOKEN") || "").trim();
  const phoneNumberId = (env("WHATSAPP_PHONE_NUMBER_ID") || "").trim();
  if (!token || !phoneNumberId) return null;
  return {
    token,
    phoneNumberId,
    templateName: (env("WHATSAPP_OTP_TEMPLATE_NAME") || "").trim() || DEFAULT_OTP_TEMPLATE_NAME,
    templateLang: (env("WHATSAPP_OTP_TEMPLATE_LANG") || "").trim() || DEFAULT_OTP_TEMPLATE_LANG,
    apiVersion: (env("WHATSAPP_API_VERSION") || "").trim() || "v23.0",
  };
}

export type OtpTemplateInput = {
  to: string; // digits only
  code: string;
};

/** AUTHENTICATION copy-code payload: body {{1}} and URL button {{1}} are both the OTP. */
export function buildOtpAuthenticationTemplateBody(
  config: Pick<OtpWhatsAppConfig, "templateName" | "templateLang">,
  input: OtpTemplateInput,
) {
  const code = cleanParam(input.code, 15);
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "template",
    template: {
      name: config.templateName,
      language: { code: config.templateLang },
      components: [
        {
          type: "body",
          parameters: [{ type: "text", text: code }],
        },
        {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: code }],
        },
      ],
    },
  };
}

/** Send temba_code_v1 (or WHATSAPP_OTP_TEMPLATE_NAME). Returns the wamid. */
export async function sendOtpTemplate(
  config: OtpWhatsAppConfig,
  input: OtpTemplateInput,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  return await postMessage(config, buildOtpAuthenticationTemplateBody(config, input), fetchFn);
}

/** Status order so a late webhook never moves a message backwards. */
export const STATUS_RANK: Record<string, number> = {
  queued: 0,
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

export function nextStatus(current: string | null | undefined, incoming: string): string | null {
  if (!["sent", "delivered", "read", "failed"].includes(incoming)) return null;
  const cur = current || "queued";
  if (incoming === "failed") return STATUS_RANK[cur] >= STATUS_RANK.delivered ? null : "failed";
  if (cur === "failed") return incoming; // a late delivery receipt wins over failed
  return (STATUS_RANK[incoming] ?? -1) > (STATUS_RANK[cur] ?? 0) ? incoming : null;
}
