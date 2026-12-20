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

const STANDALONE_OTP = /(?<!\d)\d{6}(?!\d)/g;
const SPACED_OTP = /(?<!\d)(\d{3})[\s.-](\d{3})(?!\d)/;

function lastStandaloneOtp(text: string): string | null {
  const matches = [...text.matchAll(STANDALONE_OTP)].map((m) => m[0]);
  return matches.length ? matches[matches.length - 1] : null;
}

/**
 * Text pasted into the OTP field (often the whole SMS). Prefer a standalone
 * 6-digit run (the last one after « code » / « OTP » when several appear, so a
 * 6-digit amount is not taken as the code). Else a spaced « 482 915 ». Else
 * keep digits up to 6 characters.
 */
export function extractOtp(pasted: string): string {
  const text = String(pasted ?? '');
  const keywordAt = text.search(/\b(code|otp|confirmation)\b/i);
  const searchIn = keywordAt >= 0 ? text.slice(keywordAt) : text;
  const fromKeyword = lastStandaloneOtp(searchIn);
  if (fromKeyword) return fromKeyword;
  const fromWhole = lastStandaloneOtp(text);
  if (fromWhole) return fromWhole;
  const spaced = searchIn.match(SPACED_OTP) || text.match(SPACED_OTP);
  if (spaced) return `${spaced[1]}${spaced[2]}`;
  return sanitizeOtp(text);
}

/**
 * Value typed or pasted into the OTP input. The box only ever holds digits:
 * letters and symbols are stripped. A full SMS (or more than 6 digits) is
 * reduced to the standalone 6-digit code so raw SMS text never reaches pawaPay.
 */
export function otpFromUserInput(raw: string): string {
  const text = String(raw ?? '');
  if (!text) return '';
  const digits = text.replace(/\D/g, '');
  // Letters, extra digits, or a long paste: pull the 6-digit code out of the SMS.
  if (/[^\d\s.-]/.test(text) || digits.length > OTP_LENGTH || text.trim().length > OTP_LENGTH + 3) {
    return extractOtp(text).replace(/\D/g, '').slice(0, OTP_LENGTH);
  }
  return sanitizeOtp(text);
}

/** True when a key should be ignored in the OTP box (letters, symbols). */
export function isOtpDigitKey(key: string): boolean {
  return key.length !== 1 || /\d/.test(key);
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

/** Raw pawaPay / provider English, e.g. « Payer not found », « User provided OTP does not exist. ». */
const ENGLISH_PROVIDER =
  /\b(payer|payee|not found|does not exist|provided|user|insufficient|balance|declined|cancell?ed|rejected|expired|timed? ?out|timeout|limit reached|unsupported|correspondent|unknown|internal server|bad request|unauthori[sz]ed|forbidden)\b/i;

/** French function words: a message with one of these is treated as already French. */
const FRENCH_WORDS =
  /(^|[\s'’])(le|la|les|un|une|des|du|de|ce|cette|votre|vos|vous|nous|est|pas|pour|avec|puis|et|ou|sur|dans|réessayez|vérifiez|paiement|code|numéro|solde)(?=$|[\s.,!?:;'’])/i;

/**
 * True when a server message is English technical text that must not be shown
 * to the buyer. Messages without French words that contain typical English
 * provider words count as English.
 */
export function looksLikeEnglishError(message: string | null | undefined): boolean {
  const m = String(message ?? '').trim();
  if (!m) return false;
  if (ENGLISH_TECHNICAL.test(m)) return true;
  if (FRENCH_WORDS.test(m)) return false;
  return ENGLISH_PROVIDER.test(m);
}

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
  if (code === 'PAYMENT_NOT_APPROVED') {
    if (/\b(otp|pre-?authori[sz]ation|does not exist|expired)\b/i.test(message)) {
      return {
        kind: 'otp',
        message: 'Ce code n’a pas été accepté. Vérifiez votre code à 6 chiffres ou générez-en un nouveau, puis réessayez.',
      };
    }
    return {
      kind: 'generic',
      message: 'Le paiement n’a pas été approuvé sur votre téléphone. Vérifiez votre code ou validez la demande, puis réessayez.',
    };
  }
  if (code === 'INVALID_PHONE_NUMBER' || code === 'PAYER_NOT_FOUND' || code === 'PROVIDER_MISMATCH') {
    // Never pass the raw pawaPay text through (« Payer not found »).
    const safe = message && !looksLikeEnglishError(message) ? message : `Vérifiez votre numéro ${operator}, puis réessayez.`;
    return { kind: 'phone', message: safe };
  }
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return { kind: 'network', message: 'Connexion instable. Vérifiez votre réseau, puis réessayez : vos informations sont conservées.' };
  }
  // Codes the server already phrased in French (operator unavailable, limits…).
  if (message && !looksLikeEnglishError(message)) return { kind: 'generic', message };
  return { kind: 'generic', message: GENERIC };
}

const FAILED_FALLBACK = 'Le paiement n’a pas abouti. Vérifiez votre solde et votre code, puis réessayez.';

/**
 * Message for the payment status page when a pawaPay payment failed.
 * verify-pawapay-payment sends a French reason. Older deployments send
 * « Le paiement a échoué. » or English (« Payment failed »): map those from
 * the failure code when we have one, otherwise use a French fallback.
 */
export function failedPaymentDisplayMessage(
  message: string | null | undefined,
  code?: string | null,
): string {
  const m = String(message ?? '').trim();
  const c = String(code ?? '').toUpperCase();
  const generic =
    !m ||
    /^(le paiement a échoué\.?|paiement échoué\.?|payment failed\.?)$/i.test(m) ||
    looksLikeEnglishError(m);

  if (generic) {
    if (c === 'INVALID_OTP_CODE') {
      return 'Ce code Orange Money est invalide ou expiré. Générez un nouveau code et réessayez.';
    }
    if (c === 'PAYMENT_NOT_APPROVED') {
      return 'Le paiement n’a pas été approuvé sur votre téléphone. Vérifiez votre code ou validez la demande, puis réessayez.';
    }
    if (c === 'INSUFFICIENT_BALANCE') {
      return 'Solde insuffisant sur votre compte Mobile Money. Rechargez votre compte puis réessayez.';
    }
    if (c === 'PAYER_LIMIT_REACHED' || c === 'DAILY_LIMIT_EXCEEDED' || c === 'WALLET_LIMIT_REACHED') {
      return 'Plafond Mobile Money atteint pour cette transaction. Essayez un montant plus petit ou un autre moyen de paiement.';
    }
    if (c === 'PAYER_NOT_FOUND' || c === 'INVALID_PHONE_NUMBER' || c === 'UNSUPPORTED_CORRESPONDENT') {
      return 'Ce numéro ne correspond pas à cet opérateur Mobile Money. Vérifiez le numéro ou changez d’opérateur.';
    }
    if (c === 'PAYMENT_EXPIRED' || c === 'EXPIRED' || c === 'TIMEOUT') {
      return 'Le délai de confirmation a expiré. Relancez le paiement pour recevoir un nouveau code.';
    }
    if (c === 'CANCELLED' || c === 'USER_CANCELLED' || c === 'DECLINED') {
      return 'Le paiement a été annulé. Vous pouvez réessayer quand vous voulez.';
    }
    return FAILED_FALLBACK;
  }
  return m;
}
