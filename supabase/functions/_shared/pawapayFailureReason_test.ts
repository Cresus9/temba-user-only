// deno test supabase/functions/_shared/pawapayFailureReason_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import {
  formatPawaPayFailureFrench,
  FR_PAWAPAY_FAILURE,
  readPawaPayDepositFailure,
  readStoredPawaPayFailure,
  withStoredPawaPayFailure,
} from "./pawapayFailureReason.ts";

const OTP = "Ce code Orange Money est invalide ou expiré. Générez un nouveau code et réessayez.";

Deno.test("0CA74735: PAYMENT_NOT_APPROVED + User provided OTP does not exist -> invalid/expired code", () => {
  const ipn = {
    failure: {
      at: "2026-12-12T04:24:54.650Z",
      source: "webhook",
      status: "FAILED",
      failureCode: "PAYMENT_NOT_APPROVED",
      failureMessage: "User provided OTP does not exist.",
    },
  };
  const f = readStoredPawaPayFailure(ipn);
  assertEquals(f, { failureCode: "PAYMENT_NOT_APPROVED", failureMessage: "User provided OTP does not exist." });
  assertEquals(formatPawaPayFailureFrench(f.failureCode, f.failureMessage), OTP);
});

Deno.test("OTP hints on PAYMENT_NOT_APPROVED and INVALID_OTP_CODE", () => {
  assertEquals(formatPawaPayFailureFrench("PAYMENT_NOT_APPROVED", "Pre-authorisation code expired"), OTP);
  assertEquals(formatPawaPayFailureFrench("PAYMENT_NOT_APPROVED", "OTP expired"), OTP);
  assertEquals(formatPawaPayFailureFrench("INVALID_OTP_CODE", null), OTP);
  assertEquals(formatPawaPayFailureFrench("invalid_otp_code", "whatever"), OTP);
});

Deno.test("PAYMENT_NOT_APPROVED without OTP hint -> not approved on the phone", () => {
  assertEquals(
    formatPawaPayFailureFrench("PAYMENT_NOT_APPROVED", "The customer did not approve the payment"),
    "Le paiement n'a pas été approuvé sur votre téléphone. Vérifiez votre code ou validez la demande, puis réessayez.",
  );
  assertEquals(formatPawaPayFailureFrench("PAYMENT_NOT_APPROVED", null), FR_PAWAPAY_FAILURE.notApproved);
});

Deno.test("balance, limits, phone, expiry, cancel, duplicate", () => {
  assertEquals(formatPawaPayFailureFrench("INSUFFICIENT_BALANCE", null), FR_PAWAPAY_FAILURE.balance);
  for (const c of ["PAYER_LIMIT_REACHED", "DAILY_LIMIT_EXCEEDED", "WALLET_LIMIT_REACHED"]) {
    assertEquals(formatPawaPayFailureFrench(c, null), FR_PAWAPAY_FAILURE.limit);
  }
  for (const c of ["PAYER_NOT_FOUND", "INVALID_PHONE_NUMBER", "UNSUPPORTED_CORRESPONDENT"]) {
    assertEquals(formatPawaPayFailureFrench(c, "Payer not found"), FR_PAWAPAY_FAILURE.phone);
  }
  for (const c of ["PAYMENT_EXPIRED", "EXPIRED", "TIMEOUT"]) {
    assertEquals(formatPawaPayFailureFrench(c, null), FR_PAWAPAY_FAILURE.expired);
  }
  for (const c of ["CANCELLED", "USER_CANCELLED", "DECLINED"]) {
    assertEquals(formatPawaPayFailureFrench(c, null), FR_PAWAPAY_FAILURE.cancelled);
  }
  for (const c of ["DUPLICATE_IGNORED", "IN_PROGRESS"]) {
    assertEquals(formatPawaPayFailureFrench(c, null), FR_PAWAPAY_FAILURE.inProgress);
  }
});

Deno.test("fallback is French and never echoes the raw English message", () => {
  assertEquals(formatPawaPayFailureFrench(null, null), FR_PAWAPAY_FAILURE.fallback);
  assertEquals(formatPawaPayFailureFrench("SOME_NEW_CODE", "Something odd happened at provider"), FR_PAWAPAY_FAILURE.fallback);
  assertEquals(formatPawaPayFailureFrench("SOME_NEW_CODE", "Insufficient funds on wallet"), FR_PAWAPAY_FAILURE.balance);
  assertEquals(formatPawaPayFailureFrench(null, "User provided OTP does not exist."), OTP);
  for (const [c, m] of [["X", "Payer not found"], [null, "User provided OTP does not exist."], ["Y", "Internal error"]] as const) {
    const out = formatPawaPayFailureFrench(c, m);
    if (m && out.includes(m)) throw new Error("raw English leaked: " + out);
  }
});

Deno.test("readStoredPawaPayFailure handles missing and older shapes", () => {
  assertEquals(readStoredPawaPayFailure(null), { failureCode: null, failureMessage: null });
  assertEquals(readStoredPawaPayFailure("x"), { failureCode: null, failureMessage: null });
  assertEquals(readStoredPawaPayFailure({}), { failureCode: null, failureMessage: null });
  assertEquals(
    readStoredPawaPayFailure({ failureReason: { failureCode: "INSUFFICIENT_BALANCE", failureMessage: "low" } }),
    { failureCode: "INSUFFICIENT_BALANCE", failureMessage: "low" },
  );
  assertEquals(readStoredPawaPayFailure({ failureCode: "TIMEOUT" }), { failureCode: "TIMEOUT", failureMessage: null });
});

Deno.test("readPawaPayDepositFailure reads the v2 deposit failureReason", () => {
  assertEquals(
    readPawaPayDepositFailure({ status: "FAILED", failureReason: { failureCode: "PAYMENT_NOT_APPROVED", failureMessage: "User provided OTP does not exist." } }),
    { failureCode: "PAYMENT_NOT_APPROVED", failureMessage: "User provided OTP does not exist." },
  );
  assertEquals(readPawaPayDepositFailure({ status: "COMPLETED" }), { failureCode: null, failureMessage: null });
});

Deno.test("withStoredPawaPayFailure merges and keeps an existing webhook failure", () => {
  const now = "2026-12-12T05:00:00.000Z";
  const merged = withStoredPawaPayFailure({ initiation: { a: 1 } }, { failureCode: "TIMEOUT", failureMessage: "t" }, "verify", "FAILED", now);
  assertEquals(merged, {
    initiation: { a: 1 },
    failure: { source: "verify", status: "FAILED", failureCode: "TIMEOUT", failureMessage: "t", at: now },
  });
  const webhook = { failure: { source: "webhook", failureCode: "PAYMENT_NOT_APPROVED", failureMessage: "User provided OTP does not exist." } };
  assertEquals(withStoredPawaPayFailure(webhook, { failureCode: null, failureMessage: null }, "check-pawapay-status", "FAILED", now), webhook);
  assertEquals(withStoredPawaPayFailure(null, { failureCode: "X", failureMessage: null }, "verify", "FAILED", now).failure !== undefined, true);
});
