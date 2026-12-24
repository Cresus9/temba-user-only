/**
 * Sends booking replies (session messages: text, reply buttons, lists, ticket images) through the
 * WhatsApp Cloud API. Session messages inside the 24h customer-service window are free. Uses
 * WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID (the +226 46942158 sender). Secrets are never logged.
 */
import { describeGraphError, postMessage, type FetchLike } from "../_shared/whatsappCloud.ts";
import { buildOutgoingPayload, type OutMessage } from "./bookingCore.ts";

export type ReplySenderConfig = { token: string; phoneNumberId: string; apiVersion: string };

export function readReplySenderConfig(env: (name: string) => string | undefined): ReplySenderConfig | null {
  const token = (env("WHATSAPP_TOKEN") || "").trim();
  const phoneNumberId = (env("WHATSAPP_PHONE_NUMBER_ID") || "").trim();
  if (!token || !phoneNumberId) return null;
  return { token, phoneNumberId, apiVersion: (env("WHATSAPP_API_VERSION") || "").trim() || "v23.0" };
}

export type ReplySender = (to: string, msg: OutMessage) => Promise<void>;

export function makeReplySender(config: ReplySenderConfig, fetchFn: FetchLike = fetch): ReplySender {
  return async (to, msg) => {
    await postMessage(config, buildOutgoingPayload(to, msg), fetchFn);
  };
}

const graphUrl = (config: ReplySenderConfig, path: string) =>
  "https://graph.facebook.com/" + config.apiVersion + "/" + config.phoneNumberId + "/" + path;

/** Uploads a PNG to WhatsApp (private, deleted by Meta after 30 days) and returns its media id. */
export function makeImageUploader(config: ReplySenderConfig, fetchFn: FetchLike = fetch): (png: Uint8Array) => Promise<string> {
  return async (png) => {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", "image/png");
    form.set("file", new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }), "billet-temba.png");
    const res = await fetchFn(graphUrl(config, "media"), {
      method: "POST",
      headers: { Authorization: "Bearer " + config.token },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.id) throw new Error("media: " + describeGraphError(res.status, json));
    return String(json.id);
  };
}

/** Blue ticks and "typing" (25 s at most) on the buyer's last message. */
export function makeTyping(config: ReplySenderConfig, fetchFn: FetchLike = fetch): (messageId: string) => Promise<void> {
  return async (messageId) => {
    const res = await fetchFn(graphUrl(config, "messages"), {
      method: "POST",
      headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } }),
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel();
  };
}
