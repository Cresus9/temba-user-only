// OneSignal payload for one queue row (pure; unit-tested in push_test.ts).
//
// Wave 1 routing fix:
// - `data.action_url` / `data.route` carry the in-app path, so the mobile click handler opens the right screen
//   (Mes billets, the ticket, or the event) instead of falling back to the inbox.
// - `web_url` (web push only) replaces `url`. With `url`, OneSignal on iOS/Android also opened the link in the OS,
//   which raced the in-app navigation and landed on /profile (no "my-tickets" route in the app).
// - The event image is attached when metadata.image_url is an https URL.

export const SITE = "https://tembas.com";

export type PushRow = {
  queue_id: string;
  notification_id: string;
  user_id: string;
  title: string | null;
  message: string | null;
  action_url: string | null;
  metadata: Record<string, unknown>;
};

export function absUrl(path?: string | null): string {
  if (!path) return SITE;
  return path.startsWith("http") ? path : SITE + (path.startsWith("/") ? path : "/" + path);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function httpsImage(v: unknown): string | undefined {
  const s = str(v);
  return s && /^https:\/\/\S+$/i.test(s) ? s : undefined;
}

export function buildPushPayload(row: PushRow, appId: string): Record<string, unknown> {
  const meta = row.metadata ?? {};
  const image = httpsImage(meta.image_url);
  const data: Record<string, string> = { notification_id: row.notification_id };
  const kind = str(meta.kind);
  if (kind) data.kind = kind;
  if (row.action_url) {
    data.action_url = row.action_url;
    data.route = row.action_url;
  }
  for (const k of ["event_id", "ticket_id", "order_id", "event_date_id"]) {
    const v = str(meta[k]);
    if (v) data[k] = v;
  }
  return {
    app_id: appId,
    target_channel: "push",
    include_aliases: { external_id: [row.user_id] },
    headings: { fr: row.title ?? "Temba", en: row.title ?? "Temba" },
    contents: { fr: row.message ?? "", en: row.message ?? "" },
    web_url: absUrl(row.action_url),
    idempotency_key: row.queue_id, // provider-side dedupe (30 days)
    data,
    ...(image ? { big_picture: image, ios_attachments: { image }, chrome_web_image: image } : {}),
  };
}
