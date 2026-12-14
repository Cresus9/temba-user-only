/**
 * Pure helpers for claim-free-ticket (no Deno APIs, so Vitest can import them).
 */

export const CLAIM_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * E.164 for the claimant, or null when it cannot be a real number.
 *  - "+<country><number>"        kept (8 to 15 digits; +226 must have exactly 8 local digits)
 *  - "70 12 34 56" (8 digits)    Burkina Faso, +226 added
 *  - "22670123456"               Burkina Faso with country code
 *  - "0022670123456"             00 prefix = international
 * Anything else (for example a 10 digit number with no country code) is refused instead of guessed.
 */
export function normalizeClaimPhone(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const hasPlus = text.startsWith("+");
  let digits = text.replace(/\D/g, "");

  if (!hasPlus) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (digits.length === 8) digits = "226" + digits;
    else if (!(digits.startsWith("226") && digits.length === 11)) return null;
  }

  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith("226") && digits.length !== 11) return null;
  return "+" + digits;
}

export interface ClaimInput {
  name?: unknown;
  phone?: unknown;
  email?: unknown;
}

export interface ClaimValidation {
  ok: boolean;
  name: string;
  phone: string | null;
  email: string | null;
  fieldErrors: Record<string, string>;
}

export function validateClaim(input: ClaimInput): ClaimValidation {
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  const emailRaw = String(input.email ?? "").trim().toLowerCase();
  const phoneRaw = String(input.phone ?? "").trim();
  const email = emailRaw || null;
  const phone = phoneRaw ? normalizeClaimPhone(phoneRaw) : null;

  const fieldErrors: Record<string, string> = {};
  if (name.length < 2 || name.length > 80) fieldErrors.name = "Entrez votre nom complet.";
  if (!email && !phoneRaw) fieldErrors.contact = "Entrez votre numéro de téléphone ou votre e-mail.";
  if (phoneRaw && !phone) fieldErrors.phone = "Ce numéro n’est pas valide.";
  if (email && (email.length > 254 || !CLAIM_EMAIL_RE.test(email))) fieldErrors.email = "Cet e-mail n’est pas valide.";

  return { ok: Object.keys(fieldErrors).length === 0, name, phone, email, fieldErrors };
}
