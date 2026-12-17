// deno test supabase/functions/_shared/ticketChannel_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { choosePaidTicketChannel, phoneForPaidWhatsApp } from "./ticketChannel.ts";

Deno.test("account with a real email: email only", () => {
  assertEquals(choosePaidTicketChannel({
    hasAccount: true,
    accountEmails: ["22670123456@temba.temp", "Awa@Example.com"],
    guestEmails: [null],
  }), "email");
  assertEquals(choosePaidTicketChannel({
    hasAccount: true,
    accountEmails: ["buyer@gmail.com"],
  }), "email");
});

Deno.test("phone-only account: whatsapp only, phone from order then payment then profile then temba.temp", () => {
  assertEquals(choosePaidTicketChannel({
    hasAccount: true,
    accountEmails: [null, "22675000000@temba.temp"],
    guestEmails: ["buyer@gmail.com"],
  }), "whatsapp");
  assertEquals(choosePaidTicketChannel({
    hasAccount: true,
    accountEmails: ["", "not-an-email"],
  }), "whatsapp");

  const base = {
    hasAccount: true,
    whatsappPhone: "70123456",
    paymentPhone: "22672000000",
    profilePhone: "+22671000000",
    guestPhone: "+22699999999",
    accountEmails: ["22673000000@temba.temp"],
  };
  assertEquals(phoneForPaidWhatsApp(base)?.phone, "+22670123456");
  assertEquals(phoneForPaidWhatsApp({ ...base, whatsappPhone: null })?.phone, "+22672000000");
  assertEquals(phoneForPaidWhatsApp({ ...base, whatsappPhone: null, paymentPhone: null })?.phone, "+22671000000");
  assertEquals(
    phoneForPaidWhatsApp({ ...base, whatsappPhone: null, paymentPhone: null, profilePhone: null }),
    { phone: "+22673000000", source: "account_email" },
  );
  // A guest number is not used for an account.
  assertEquals(phoneForPaidWhatsApp({
    hasAccount: true,
    guestPhone: "+22699999999",
    accountEmails: ["buyer@gmail.com"],
  }), null);
});

Deno.test("guest with a real email: email only, even when a payment phone exists", () => {
  assertEquals(choosePaidTicketChannel({
    hasAccount: false,
    guestEmails: ["22670123456@temba.temp", "Invite@Example.com"],
    accountEmails: ["buyer@gmail.com"],
  }), "email");
});

Deno.test("guest without an email: whatsapp only, payment phone then order phone then guest phone", () => {
  assertEquals(choosePaidTicketChannel({
    hasAccount: false,
    guestEmails: [null, "22676000000@temba.temp"],
  }), "whatsapp");
  assertEquals(choosePaidTicketChannel({
    hasAccount: false,
    guestEmails: ["", "   "],
  }), "whatsapp");

  assertEquals(phoneForPaidWhatsApp({
    hasAccount: false,
    paymentPhone: "22672000000",
    whatsappPhone: "70111111",
    guestPhone: "+22699999999",
  })?.phone, "+22672000000");
  assertEquals(phoneForPaidWhatsApp({
    hasAccount: false,
    whatsappPhone: "70 11 11 11",
    guestPhone: "+22699999999",
  })?.phone, "+22670111111");
  assertEquals(phoneForPaidWhatsApp({
    hasAccount: false,
    guestPhone: "70 22 22 22",
  }), { phone: "+22670222222", source: "guest" });
});
