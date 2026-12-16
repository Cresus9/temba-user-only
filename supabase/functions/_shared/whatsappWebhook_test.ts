// deno test supabase/functions/_shared/whatsappWebhook_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { checkVerifyHandshake, parseStatusUpdates, safeEqual, verifyMetaSignature } from "./whatsappWebhook.ts";

async function sign(body: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return "sha256=" + [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("signature: valid, wrong secret, missing, tampered", async () => {
  const body = '{"entry":[]}';
  const good = await sign(body, "app-secret");
  assertEquals(await verifyMetaSignature(body, good, "app-secret"), true);
  assertEquals(await verifyMetaSignature(body, good, "other"), false);
  assertEquals(await verifyMetaSignature(body, null, "app-secret"), false);
  assertEquals(await verifyMetaSignature(body + " ", good, "app-secret"), false);
  assertEquals(await verifyMetaSignature(body, good, ""), false);
});

Deno.test("handshake needs mode=subscribe and the right token", () => {
  const u = (q: string) => new URL(`https://x.test/?${q}`);
  assertEquals(checkVerifyHandshake(u("hub.mode=subscribe&hub.verify_token=tok&hub.challenge=42"), "tok"), "42");
  assertEquals(checkVerifyHandshake(u("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=42"), "tok"), null);
  assertEquals(checkVerifyHandshake(u("hub.mode=other&hub.verify_token=tok&hub.challenge=42"), "tok"), null);
  assertEquals(checkVerifyHandshake(u("hub.mode=subscribe&hub.verify_token=&hub.challenge=42"), ""), null);
  assertEquals(safeEqual("a", "ab"), false);
});

Deno.test("status parsing keeps only statuses and the first error", () => {
  const payload = {
    entry: [{ changes: [{ value: {
      messages: [{ id: "inbound" }],
      statuses: [
        { id: "wamid.1", status: "delivered", timestamp: "1767600000" },
        { id: "wamid.2", status: "failed", timestamp: "1767600001", errors: [{ code: 131026, title: "Message undeliverable" }] },
        { status: "read" },
      ],
    } }] }],
  };
  const out = parseStatusUpdates(payload);
  assertEquals(out.length, 2);
  assertEquals(out[0], { waMessageId: "wamid.1", status: "delivered", at: "2026-01-05T08:00:00.000Z", error: null, errorCode: null });
  assertEquals(out[1].error, "131026 · Message undeliverable");
  assertEquals(parseStatusUpdates(null), []);
});
