// Pure helpers: turn a pawaPay failure (failureCode + failureMessage) into a
// clear French message for the buyer, and read / store that failure on the
// payments row (payments.ipn_data.failure, jsonb — no schema change).
//
// The raw pawaPay failureMessage is English ("User provided OTP does not exist.")
// and must never be shown to the buyer: it is only used to pick the right French
// wording, and kept in ipn_data for support.

export const FR_PAWAPAY_FAILURE = {
  otp: "Ce code Orange Money est invalide ou expiré. Générez un nouveau code et réessayez.",
  notApproved:
    "Le paiement n'a pas été approuvé sur votre téléphone. Vérifiez votre code ou validez la demande, puis réessayez.",
  balance: "Solde insuffisant sur votre compte Mobile Money. Rechargez votre compte puis réessayez.",
  limit:
    "Plafond Mobile Money atteint pour cette transaction. Essayez un montant plus petit ou un autre moyen de paiement.",
  phone: "Ce numéro ne correspond pas à cet opérateur Mobile Money. Vérifiez le numéro ou changez d'opérateur.",
  expired: "Le délai de confirmation a expiré. Relancez le paiement pour recevoir un nouveau code.",
  cancelled: "Le paiement a été annulé. Vous pouvez réessayer quand vous voulez.",
  inProgress: "Un paiement est déjà en cours pour cette commande. Patientez quelques instants avant de réessayer.",
  fallback: "Le paiement n'a pas abouti. Vérifiez votre solde et votre code, puis réessayez.",
} as const;

export type PawaPayFailureInfo = {
  failureCode: string | null;
  failureMessage: string | null;
};

const OTP_HINT = /\b(otp|one[- ]time|pre-?authori[sz]ation|does not exist|expired|invalid code)\b/i;
const BALANCE_HINT = /insufficient|not enough (funds|balance)|balance too low/i;
const LIMIT_HINT = /limit/i;
const EXPIRED_HINT = /expired|timed? ?out|timeout/i;
const CANCEL_HINT = /cancel|declin/i;
const PHONE_HINT = /payer not found|not found|invalid (phone|msisdn|number)|unsupported/i;

/**
 * Map pawaPay failureCode (+ failureMessage when the code is generic) to a
 * French sentence. Always returns French, never the raw pawaPay text.
 */
export function formatPawaPayFailureFrench(
  failureCode: string | null | undefined,
  failureMessage: string | null | undefined,
): string {
  const code = String(failureCode ?? "").trim().toUpperCase();
  const msg = String(failureMessage ?? "");

  if (code === "INVALID_OTP_CODE") return FR_PAWAPAY_FAILURE.otp;
  if (code === "PAYMENT_NOT_APPROVED") {
    return OTP_HINT.test(msg) ? FR_PAWAPAY_FAILURE.otp : FR_PAWAPAY_FAILURE.notApproved;
  }
  if (code === "INSUFFICIENT_BALANCE") return FR_PAWAPAY_FAILURE.balance;
  if (["PAYER_LIMIT_REACHED", "DAILY_LIMIT_EXCEEDED", "WALLET_LIMIT_REACHED", "LIMIT_EXCEEDED"].includes(code)) {
    return FR_PAWAPAY_FAILURE.limit;
  }
  if (["PAYER_NOT_FOUND", "INVALID_PHONE_NUMBER", "UNSUPPORTED_CORRESPONDENT", "INVALID_PAYER_FORMAT"].includes(code)) {
    return FR_PAWAPAY_FAILURE.phone;
  }
  if (["PAYMENT_EXPIRED", "EXPIRED", "TIMEOUT", "TIMED_OUT"].includes(code)) return FR_PAWAPAY_FAILURE.expired;
  if (["CANCELLED", "CANCELED", "USER_CANCELLED", "USER_CANCELED", "DECLINED"].includes(code)) {
    return FR_PAWAPAY_FAILURE.cancelled;
  }
  if (["DUPLICATE_IGNORED", "IN_PROGRESS", "PAYMENT_IN_PROGRESS"].includes(code)) return FR_PAWAPAY_FAILURE.inProgress;

  // Unknown or missing code: use hints in the (English) message, still answering in French.
  if (OTP_HINT.test(msg)) return FR_PAWAPAY_FAILURE.otp;
  if (BALANCE_HINT.test(msg)) return FR_PAWAPAY_FAILURE.balance;
  if (LIMIT_HINT.test(msg)) return FR_PAWAPAY_FAILURE.limit;
  if (EXPIRED_HINT.test(msg)) return FR_PAWAPAY_FAILURE.expired;
  if (CANCEL_HINT.test(msg)) return FR_PAWAPAY_FAILURE.cancelled;
  if (PHONE_HINT.test(msg)) return FR_PAWAPAY_FAILURE.phone;
  return FR_PAWAPAY_FAILURE.fallback;
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/**
 * Read failureCode / failureMessage stored on the payment row.
 * Preferred: ipn_data.failure (written by pawapay-webhook). Fallbacks cover
 * older shapes: ipn_data.failureReason, top-level ipn_data.failureCode.
 */
export function readStoredPawaPayFailure(ipnData: unknown): PawaPayFailureInfo {
  const ipn = asObject(ipnData);
  if (!ipn) return { failureCode: null, failureMessage: null };
  const failure = asObject(ipn.failure);
  const reason = asObject(ipn.failureReason) ?? asObject(failure?.failureReason);
  const failureCode = str(failure?.failureCode) ?? str(reason?.failureCode) ?? str(ipn.failureCode);
  const failureMessage =
    str(failure?.failureMessage) ?? str(reason?.failureMessage) ?? str(ipn.failureMessage);
  return { failureCode, failureMessage };
}

/** Extract failureCode / failureMessage from a pawaPay deposit object (GET /v2/deposits data, webhook body). */
export function readPawaPayDepositFailure(deposit: unknown): PawaPayFailureInfo {
  const d = asObject(deposit);
  if (!d) return { failureCode: null, failureMessage: null };
  const reason = asObject(d.failureReason);
  return {
    failureCode: str(reason?.failureCode) ?? str(d.failureCode),
    failureMessage: str(reason?.failureMessage) ?? str(d.failureMessage),
  };
}

/**
 * Build the new ipn_data with the failure recorded, keeping everything already
 * stored. If the webhook already recorded a failure with a code, keep it.
 */
export function withStoredPawaPayFailure(
  ipnData: unknown,
  failure: PawaPayFailureInfo,
  source: string,
  status: string | null,
  now: string = new Date().toISOString(),
): Record<string, unknown> {
  const previous = asObject(ipnData) ?? {};
  const existing = asObject(previous.failure);
  if (existing && str(existing.failureCode)) return previous;
  return {
    ...previous,
    failure: {
      source,
      status,
      failureCode: failure.failureCode,
      failureMessage: failure.failureMessage,
      at: now,
    },
  };
}
