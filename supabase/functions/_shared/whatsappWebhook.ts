// deno-lint-ignore-file no-explicit-any
/** Pure helpers for the Meta WhatsApp webhook (verification, signature, status parsing). */

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** X-Hub-Signature-256 is "sha256=" + HMAC-SHA256(app secret, raw body) in hex. */
export async function verifyMetaSignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  return safeEqual(mac, header.slice("sha256=".length).toLowerCase());
}

/** GET handshake: returns the challenge to echo, or null when the token does not match. */
export function checkVerifyHandshake(url: URL, verifyToken: string): string | null {
  if (!verifyToken) return null;
  if (url.searchParams.get("hub.mode") !== "subscribe") return null;
  const given = url.searchParams.get("hub.verify_token") || "";
  if (!safeEqual(given, verifyToken)) return null;
  return url.searchParams.get("hub.challenge") || "";
}

export type StatusUpdate = { waMessageId: string; status: string; at: string | null; error: string | null; errorCode: number | null };

/** Flattens entry[].changes[].value.statuses[] of a messages webhook. Ignores everything else. */
export function parseStatusUpdates(payload: any): StatusUpdate[] {
  const out: StatusUpdate[] = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const st of Array.isArray(change?.value?.statuses) ? change.value.statuses : []) {
        if (!st?.id || !st?.status) continue;
        const ts = Number(st.timestamp);
        const e = Array.isArray(st.errors) ? st.errors[0] : null;
        out.push({
          waMessageId: String(st.id),
          status: String(st.status),
          at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null,
          error: e ? [e.code, e.title || e.message].filter(Boolean).join(" · ").slice(0, 500) || null : null,
          errorCode: e && Number.isFinite(Number(e.code)) ? Number(e.code) : null,
        });
      }
    }
  }
  return out;
}
