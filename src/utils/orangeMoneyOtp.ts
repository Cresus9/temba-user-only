// Orange Money Burkina Faso asks for a 6-digit one-time code (pre-authorisation)
// that the buyer generates with USSD before paying. These helpers keep the input
// strict and turn pawaPay failures into messages the buyer can act on.
//
// USSD: the codebase has always shown *144*4*6*{montant}# (amount in the code).
// pawaPay's own guide for ORANGE_BFA gives *144*4*6# then « Entrez le montant »,
// « Entrez le code PIN », « Use OTP »: both reach the same menu.

export const OTP_LENGTH = 6;

/** Digits only, at most 6: « 123 456 » becomes « 123456 ». */
export function sanitizeOtp(raw: string): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, OTP_LENGTH);
}

/**
 * Text pasted into the OTP field (often the whole SMS). Prefer a standalone
 * 6-digit run, else the digits typed with spaces or dashes (« 123 456 »).
 */
export function extractOtp(pasted: string): string {
  const text = String(pasted ?? '');
  const standalone = text.match(/(?<!\d)\d{6}(?!\d)/);
  if (standalone) return standalone[0];
  return sanitizeOtp(text);
}

export function isValidOtp(value: string): boolean {
  return new RegExp(`^\\d{${OTP_LENGTH}}$`).test(value);
}

/** French validation message, or null when the code is exactly 6 digits. */
export function otpValidationMessage(value: string): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 0) return 'Entrez le code à 6 chiffres reçu par SMS.';
  if (digits.length < OTP_LENGTH) {
    const missing = OTP_LENGTH - digits.length;
    return `Le code doit avoir 6 chiffres : il en manque ${missing}.`;
  }
  if (digits.length > OTP_LENGTH) return 'Ce code a plus de 6 chiffres. Vérifiez le SMS reçu.';
  return null;
}

/** USSD that generates the code, with the order amount (whole francs). */
export function orangeUssdCode(amount: number): string {
  const whole = Math.max(1, Math.round(Number(amount) || 0));
  return `*144*4*6*${whole}#`;
}

export type MobileMoneyErrorKind = 'otp' | 'balance' | 'phone' | 'busy' | 'network' | 'generic';

export interface MobileMoneyError {
  kind: MobileMoneyErrorKind;
  message: string;
}

const GENERIC =
  'Le paiement n’a pas pu démarrer. Vos informations sont conservées : réessayez, ou choisissez un autre moyen de paiement.';

const ENGLISH_TECHNICAL = /^(failed|invalid|unexpected|no |http|error|typeerror|payment creation|payment_id|aucun id)/i;

/**
 * Turn what the payment call threw into one French message and a kind.
 * `code` is the pawaPay / Temba error code when the server sent one.
 */
export function describeMobileMoneyError(
  input: { code?: string | null; message?: string | null },
  ctx: { amount: number; provider: 'orange' | 'moov' | string },
): MobileMoneyError {
  const code = String(input.code ?? '').toUpperCase();
  const message = String(input.message ?? '').trim();
  const operator = ctx.provider === 'moov' ? 'Moov Money' : 'Orange Money';

  if (code === 'INVALID_OTP_CODE' || code === 'PRE_AUTH_REQUIRED' || /\b(otp|pre-?authori[sz]ation)\b/i.test(message)) {
    const ussd = ctx.provider === 'moov' ? '' : ` avec ${orangeUssdCode(ctx.amount)}`;
    return {
      kind: 'otp',
      message: `Ce code n’a pas été accepté. Vérifiez votre code à 6 chiffres ou générez-en un nouveau${ussd}, puis saisissez-le ici. Générez-le juste avant de payer.`,
    };
  }
  if (code === 'INSUFFICIENT_BALANCE') {
    return {
      kind: 'balance',
      message: `Solde insuffisant sur votre compte ${operator}. Rechargez-le, ou choisissez un autre moyen de paiement, puis réessayez.`,
    };
  }
  if (code === 'PAYMENT_IN_PROGRESS') {
    return {
      kind: 'busy',
      message: 'Un paiement est déjà en cours sur ce numéro. Attendez quelques minutes, puis réessayez.',
    };
  }
  if (code === 'INVALID_PHONE_NUMBER' || code === 'PAYER_NOT_FOUND' || code === 'PROVIDER_MISMATCH') {
    return { kind: 'phone', message: message || `Vérifiez votre numéro ${operator}, puis réessayez.` };
  }
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return { kind: 'network', message: 'Connexion instable. Vérifiez votre réseau, puis réessayez : vos informations sont conservées.' };
  }
  // Codes the server already phrased in French (operator unavailable, limits…).
  if (code && message && !ENGLISH_TECHNICAL.test(message)) return { kind: 'generic', message };
  if (!code && message && !ENGLISH_TECHNICAL.test(message)) return { kind: 'generic', message };
  return { kind: 'generic', message: GENERIC };
}
