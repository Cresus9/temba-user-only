/**
 * Burkina Faso (+226) Mobile Money checkout helpers.
 * Local numbers are exactly 8 digits. Orange prefixes follow the national plan
 * used at checkout; a mismatch is a warning only (number portability).
 */

export const BURKINA_DIAL_CODE = '226';
export const BURKINA_LOCAL_LENGTH = 8;

/** Orange Burkina: 04–07, 54–57, 64–67, 74–77. */
const ORANGE_BF_PREFIXES = new Set([
  '04', '05', '06', '07',
  '54', '55', '56', '57',
  '64', '65', '66', '67',
  '74', '75', '76', '77',
]);

const MOOV_BF_PREFIXES = new Set([
  '01', '02', '03',
  '50', '51', '52', '53',
  '60', '61', '62', '63',
  '70', '71', '72', '73',
]);

const TELECEL_BF_PREFIXES = new Set(['58', '68', '69', '78', '79']);

export function isBurkinaDialCode(dialCode: string | null | undefined): boolean {
  return String(dialCode ?? '').replace(/\D/g, '') === BURKINA_DIAL_CODE;
}

/**
 * Local 8-digit part of a Burkina number. Accepts « 70 12 34 56 »,
 * « 70123456 », or a pasted « +226 70 12 34 56 ».
 */
export function burkinaLocalDigits(raw: string, dialCode: string = `+${BURKINA_DIAL_CODE}`): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  const cc = String(dialCode ?? '').replace(/\D/g, '') || BURKINA_DIAL_CODE;
  if (digits.startsWith(`00${cc}`)) digits = digits.slice(2 + cc.length);
  else if (digits.startsWith(cc) && digits.length >= cc.length + BURKINA_LOCAL_LENGTH) {
    digits = digits.slice(cc.length);
  }
  return digits;
}

export function isBurkinaLocalNumber(raw: string, dialCode: string = `+${BURKINA_DIAL_CODE}`): boolean {
  return burkinaLocalDigits(raw, dialCode).length === BURKINA_LOCAL_LENGTH;
}

/** French error when a +226 payment number is not exactly 8 local digits. */
export function burkinaPhoneValidationMessage(
  raw: string,
  dialCode: string = `+${BURKINA_DIAL_CODE}`,
): string | null {
  if (!isBurkinaDialCode(dialCode) && !String(raw ?? '').replace(/\D/g, '').startsWith(BURKINA_DIAL_CODE)) {
    return null;
  }
  const local = burkinaLocalDigits(raw, isBurkinaDialCode(dialCode) ? dialCode : `+${BURKINA_DIAL_CODE}`);
  if (local.length === 0) return 'Entrez votre numéro.';
  if (local.length < BURKINA_LOCAL_LENGTH) {
    const missing = BURKINA_LOCAL_LENGTH - local.length;
    return missing === 1
      ? 'Un numéro burkinabè a 8 chiffres. Il en manque 1.'
      : `Un numéro burkinabè a 8 chiffres. Il en manque ${missing}.`;
  }
  if (local.length > BURKINA_LOCAL_LENGTH) {
    return 'Un numéro burkinabè a 8 chiffres. Vérifiez votre numéro : il y en a en trop.';
  }
  return null;
}

export function burkinaOperatorFromPrefix(prefix: string): 'orange' | 'moov' | 'telecel' | null {
  if (ORANGE_BF_PREFIXES.has(prefix)) return 'orange';
  if (MOOV_BF_PREFIXES.has(prefix)) return 'moov';
  if (TELECEL_BF_PREFIXES.has(prefix)) return 'telecel';
  return null;
}

/**
 * Non-blocking warning when Orange Money is selected and the +226 number
 * starts with a non-Orange prefix. Empty when the prefix is Orange, unknown
 * yet, or the country is not Burkina.
 */
export function orangePrefixWarning(
  raw: string,
  dialCode: string,
  provider: string,
): string | null {
  if (String(provider ?? '').toLowerCase() !== 'orange') return null;
  if (!isBurkinaDialCode(dialCode)) return null;
  const local = burkinaLocalDigits(raw, dialCode);
  if (local.length < 2) return null;
  const prefix = local.slice(0, 2);
  if (ORANGE_BF_PREFIXES.has(prefix)) return null;
  const operator = burkinaOperatorFromPrefix(prefix);
  const looksLike =
    operator === 'moov'
      ? 'Moov Africa'
      : operator === 'telecel'
        ? 'Telecel'
        : 'un autre opérateur (Moov ou Telecel)';
  return `Ce numéro semble être ${looksLike}, pas Orange Money. Entrez le numéro Orange qui a généré le code *144*4*6*…#. Vous pouvez continuer si ce numéro a été porté chez Orange.`;
}
