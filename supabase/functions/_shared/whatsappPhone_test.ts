// deno test supabase/functions/_shared/whatsappPhone_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import {
  maskE164,
  normalizeE164,
  phoneFromTembaTempEmail,
  readPaymentPhone,
  resolveBuyerWhatsAppPhone,
  toWaId,
} from "./whatsappPhone.ts";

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

Deno.test("temba.temp emails yield the account phone", () => {
  assertEquals(phoneFromTembaTempEmail("22670123456@temba.temp"), "+22670123456");
  assertEquals(phoneFromTembaTempEmail("  70123456@TEMBA.TEMP "), "+22670123456");
  assertEquals(phoneFromTembaTempEmail("33612345678@temba.temp"), "+33612345678");
  assertEquals(phoneFromTembaTempEmail("buyer@gmail.com"), null);
  assertEquals(phoneFromTembaTempEmail("not-a-phone@temba.temp"), null);
  assertEquals(phoneFromTembaTempEmail(null), null);
});

Deno.test("payment phone reads metadata.phone, then a nested payer number", () => {
  assertEquals(readPaymentPhone({ phone: "22670123456", payer: { phone: "22671000000" } }), "22670123456");
  assertEquals(readPaymentPhone({ payer: { accountDetails: { phoneNumber: "22672000000" } } }), "22672000000");
  assertEquals(readPaymentPhone({ payerPhone: "+226 73 00 00 00" }), "+226 73 00 00 00");
  assertEquals(readPaymentPhone(null), null);
  assertEquals(readPaymentPhone({ email: "a@b.c" }), null);
});

Deno.test("buyer phone priority: order, payment, profile, temba.temp, guest", () => {
  const all = {
    whatsappPhone: "70123456",
    paymentPhone: "22672000000",
    profilePhone: "+22671000000",
    emails: ["22673000000@temba.temp"],
    guestPhone: "+22699999999",
  };
  assertEquals(resolveBuyerWhatsAppPhone(all), { phone: "+22670123456", source: "order" });
  assertEquals(resolveBuyerWhatsAppPhone({ ...all, whatsappPhone: null }), { phone: "+22672000000", source: "payment" });
  assertEquals(
    resolveBuyerWhatsAppPhone({ ...all, whatsappPhone: null, paymentPhone: "" }),
    { phone: "+22671000000", source: "profile" },
  );
  assertEquals(
    resolveBuyerWhatsAppPhone({ ...all, whatsappPhone: null, paymentPhone: null, profilePhone: null }),
    { phone: "+22673000000", source: "account_email" },
  );
  assertEquals(
    resolveBuyerWhatsAppPhone({ guestPhone: "70 11 11 11", emails: ["buyer@gmail.com"] }),
    { phone: "+22670111111", source: "guest" },
  );
  assertEquals(resolveBuyerWhatsAppPhone({ emails: ["buyer@gmail.com"], whatsappPhone: "abc" }), null);
});

Deno.test("toWaId and maskE164", () => {
  assertEquals(toWaId("+22670123456"), "22670123456");
  assertEquals(maskE164("+22670123456"), "+226 70 •• •• 56");
  assertEquals(maskE164(""), "");
});
