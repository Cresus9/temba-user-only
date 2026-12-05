// deno test supabase/functions/_shared/whatsappPhone_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { maskE164, normalizeE164, toWaId } from "./whatsappPhone.ts";

Deno.test("Burkina numbers default to +226", () => {
  assertEquals(normalizeE164("70 12 34 56"), "+22670123456");
  assertEquals(normalizeE164("70123456"), "+22670123456");
  assertEquals(normalizeE164("+226 70 12 34 56"), "+22670123456");
  assertEquals(normalizeE164("22670123456"), "+22670123456");
  assertEquals(normalizeE164("0022670123456"), "+22670123456");
});

Deno.test("Moov numbers keep their leading 0, a stray trunk 0 is dropped", () => {
  assertEquals(normalizeE164("01 23 45 67"), "+22601234567");
  assertEquals(normalizeE164("+226 02 34 56 78"), "+22602345678");
  assertEquals(normalizeE164("070123456"), "+22670123456");
  assertEquals(normalizeE164("+226070123456"), "+22670123456");
});

Deno.test("other countries need their prefix", () => {
  assertEquals(normalizeE164("+33 6 12 34 56 78"), "+33612345678");
  assertEquals(normalizeE164("0033612345678"), "+33612345678");
  assertEquals(normalizeE164("+1 (631) 555-0100"), "+16315550100");
  assertEquals(normalizeE164("+225 07 12 34 56 78"), "+2250712345678");
});

Deno.test("a different default country", () => {
  assertEquals(normalizeE164("0612345678", "33"), "+33612345678");
  assertEquals(normalizeE164("6315550100", "1"), "+16315550100");
});

Deno.test("garbage is rejected, never guessed", () => {
  for (const bad of [null, undefined, "", "   ", "abc", "123", "1234567", "+12", "+1234567890123456", "0022", "7012345"]) {
    assertEquals(normalizeE164(bad), null, `should reject ${String(bad)}`);
  }
});

Deno.test("toWaId and maskE164", () => {
  assertEquals(toWaId("+22670123456"), "22670123456");
  assertEquals(maskE164("+22670123456"), "+226 70 •• •• 56");
  assertEquals(maskE164(""), "");
});
