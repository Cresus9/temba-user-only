/**
 * Sends booking replies (session messages: text, reply buttons, lists) through the WhatsApp Cloud API.
 * Session messages inside the 24h customer-service window are free. Uses WHATSAPP_TOKEN and
 * WHATSAPP_PHONE_NUMBER_ID (the +226 46942158 sender). Secrets are never logged.
 */
import { postMessage, type FetchLike } from "../_shared/whatsappCloud.ts";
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
