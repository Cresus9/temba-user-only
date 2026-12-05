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
 * If the token, phone number ID or template name is missing, the feature is off.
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
  mediaId: string;
  filename: string;
  buyerName: string;
  eventTitle: string;
  dateText: string;
  orderRef: string;
  ticketsPath: string; // "profile/my-tickets" | "find-tickets" (suffix of the URL button)
};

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
          type: "header",
          parameters: [{ type: "document", document: { id: input.mediaId, filename: input.filename } }],
        },
        {
          type: "body",
          parameters: [
            { type: "text", text: cleanParam(input.buyerName, 40, "à vous") },
            { type: "text", text: cleanParam(input.eventTitle, 80) },
            { type: "text", text: cleanParam(input.dateText, 40) },
            { type: "text", text: cleanParam(input.orderRef, 16) },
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
  constructor(message: string, status: number) {
    super(message);
    this.name = "WhatsAppApiError";
    this.status = status;
  }
}

/** Upload the ticket PDF; returns the media id used as the template's document header. */
export async function uploadPdfMedia(
  config: WhatsAppConfig,
  pdf: Uint8Array,
  filename: string,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", "application/pdf");
  form.append("file", new Blob([pdf as BlobPart], { type: "application/pdf" }), filename);
  const res = await timedFetch(
    fetchFn,
    `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/media`,
    { method: "POST", headers: { Authorization: `Bearer ${config.token}` }, body: form },
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.id) throw new WhatsAppApiError(`media upload: ${describeGraphError(res.status, body)}`, res.status);
  return String(body.id);
}

/** Send the approved template. Returns the wamid. */
export async function sendTicketTemplate(
  config: WhatsAppConfig,
  input: TicketTemplateInput,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const res = await timedFetch(
    fetchFn,
    `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildTicketTemplateBody(config, input)),
    },
  );
  const body = await res.json().catch(() => ({}));
  const wamid = body?.messages?.[0]?.id;
  if (!res.ok || !wamid) throw new WhatsAppApiError(`send: ${describeGraphError(res.status, body)}`, res.status);
  return String(wamid);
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
