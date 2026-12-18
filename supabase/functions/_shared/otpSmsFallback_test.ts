// deno test --node-modules-dir=none supabase/functions/_shared/otpSmsFallback_test.ts
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { fakeDb } from "./fakeDb_test_helper.ts";
import {
  deliverOtpSmsFallback,
  isOtpWhatsAppMessage,
  sameOtpGeneration,
  type OtpMessageRow,
} from "./otpSmsFallback.ts";
import { DEFAULT_OTP_TEMPLATE_NAME } from "./whatsappCloud.ts";
import { SMS_PREFIX } from "./otpSms.ts";

const PHONE = "+22670123456";
const CODE = "482913";
const CREATED = "2026-12-18T09:00:00.000Z";
const EXPIRES = "2026-12-18T09:10:00.000Z";
const NOW = new Date("2026-12-18T09:05:00.000Z");

function message(over: Partial<OtpMessageRow> = {}): OtpMessageRow {
  return {
    id: "msg-1",
    phone: PHONE,
    kind: "otp",
    template_name: "temba_code_v1",
    campaign: `otp:${CREATED}`,
    sms_fallback_at: null,
    ...over,
  };
}

function setup(otpOver: Record<string, unknown> = {}, msgOver: Partial<OtpMessageRow> = {}) {
  const db = fakeDb({
    otp_codes: [{ phone: PHONE, code: CODE, expires_at: EXPIRES, verified: false, created_at: CREATED, ...otpOver }],
    whatsapp_messages: [{ ...message(), ...msgOver }],
  });
  const sends: { to: string; body: string }[] = [];
  let failTimes = 0;
  const sendSms = (to: string, body: string) => {
    sends.push({ to, body });
    if (failTimes > 0) {
      failTimes -= 1;
      return Promise.resolve({ ok: false as const, status: 503, error: "down", raw: "" });
    }
    return Promise.resolve({ ok: true as const, sid: "SM1", status: 201, error: "", raw: "" });
  };
  return {
    db,
    sends,
    failNext(n: number) {
      failTimes = n;
    },
    run: (row: OtpMessageRow = message(msgOver)) =>
      deliverOtpSmsFallback(db, row, { now: () => NOW, templateName: DEFAULT_OTP_TEMPLATE_NAME, sendSms }),
  };
}

Deno.test("template match is kind otp or temba_code_v1, not a ticket template", () => {
  assertEquals(DEFAULT_OTP_TEMPLATE_NAME, "temba_code_v1");
  assertEquals(isOtpWhatsAppMessage({ kind: "otp", template_name: "other" }), true);
  assertEquals(isOtpWhatsAppMessage({ kind: null, template_name: "temba_code_v1" }), true);
  assertEquals(isOtpWhatsAppMessage({ kind: "ticket", template_name: "temba_billets_v1" }), false);
  assertEquals(isOtpWhatsAppMessage({ kind: "promo", template_name: "temba_promo_evenement_v2" }), false);
  assertEquals(sameOtpGeneration(`otp:${CREATED}`, "2026-12-18T09:00:00+00:00"), true);
  assertEquals(sameOtpGeneration(`otp:${CREATED}`, "2026-12-18T09:02:00.000Z"), false);
});

Deno.test("Meta 131026 failed OTP sends one Twilio SMS and a duplicate webhook does not", async () => {
  const ctx = setup();
  const snap = message();
  assertEquals(await ctx.run(snap), "sent");
  assertEquals(ctx.sends.length, 1);
  assertEquals(ctx.sends[0].to, PHONE);
  assertStringIncludes(ctx.sends[0].body, `${SMS_PREFIX}: ${CODE}`);
  // Same in-memory snapshot (sms_fallback_at still null): the DB claim blocks the second send.
  assertEquals(await ctx.run(snap), "skipped");
  assertEquals(ctx.sends.length, 1);
  assertEquals(ctx.db.tables.whatsapp_messages[0].sms_fallback_at, NOW.toISOString());
});

Deno.test("a failed SMS releases the claim so a later webhook can send once", async () => {
  const ctx = setup();
  ctx.failNext(1);
  const snap = message();
  assertEquals(await ctx.run(snap), "failed");
  assertEquals(ctx.db.tables.whatsapp_messages[0].sms_fallback_at, null);
  assertEquals(await ctx.run(snap), "sent");
  assertEquals(await ctx.run(snap), "skipped");
  assertEquals(ctx.sends.length, 2);
});

Deno.test("verified, expired, replaced, or non-OTP rows do not send an SMS", async () => {
  const verified = setup({ verified: true });
  assertEquals(await verified.run(), "skipped");
  assertEquals(verified.sends.length, 0);

  const expired = setup({ expires_at: "2026-12-18T09:04:00.000Z" });
  assertEquals(await expired.run(), "skipped");
  assertEquals(expired.sends.length, 0);

  const replaced = setup({ created_at: "2026-12-18T09:03:00.000Z" });
  assertEquals(await replaced.run(), "skipped");
  assertEquals(replaced.sends.length, 0);

  const ticket = setup({}, { kind: "ticket", template_name: "temba_billets_v1", campaign: null });
  assertEquals(await ticket.run(message({ kind: "ticket", template_name: "temba_billets_v1", campaign: null })), "skipped");
  assertEquals(ticket.sends.length, 0);
});

Deno.test("an OTP row matched by template name temba_code_v1 still falls back", async () => {
  const ctx = setup({}, { kind: null, template_name: "temba_code_v1" });
  assertEquals(await ctx.run(message({ kind: null, template_name: "temba_code_v1" })), "sent");
  assertEquals(ctx.sends.length, 1);
});
