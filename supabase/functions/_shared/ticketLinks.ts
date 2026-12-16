// deno-lint-ignore-file no-explicit-any
/**
 * Per-order ticket links: https://tembas.com/t/<token>
 * Table public.ticket_links (service role only). 256-bit random token, looked up by its sha256.
 * No heavy imports: used by finalize-order (WhatsApp sender) and the ticket-link function.
 */

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes, base64url, 43 characters. */
export function newLinkToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

export async function hashLinkToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function isLinkToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

/**
 * The order's active link token, created if missing. Returns null on any error
 * (missing table, insert failure): callers fall back and never throw.
 */
export async function getOrCreateTicketLink(supabase: any, orderId: string, purpose = "whatsapp"): Promise<string | null> {
  try {
    const now = new Date().toISOString();
    const findActive = async () => {
      const { data, error } = await supabase
        .from("ticket_links")
        .select("token, expires_at")
        .eq("order_id", orderId)
        .is("revoked_at", null)
        .maybeSingle();
      if (error) throw error;
      if (data?.token && (!data.expires_at || data.expires_at > now)) return String(data.token);
      return data ? "expired" : null;
    };
    const existing = await findActive();
    if (existing && existing !== "expired") return existing;
    if (existing === "expired") {
      await supabase
        .from("ticket_links")
        .update({ revoked_at: now, revoked_reason: "expired" })
        .eq("order_id", orderId)
        .is("revoked_at", null);
    }
    const token = newLinkToken();
    const { error } = await supabase
      .from("ticket_links")
      .insert({ order_id: orderId, token, token_hash: await hashLinkToken(token), purpose });
    if (error) {
      // Lost a race with a parallel call (one active link per order): use the winner.
      if (error.code === "23505") {
        const again = await findActive();
        return again && again !== "expired" ? again : null;
      }
      throw error;
    }
    return token;
  } catch (err) {
    console.error("[ticket-links] get-or-create failed:", err instanceof Error ? err.message : (err as any)?.message || err);
    return null;
  }
}
