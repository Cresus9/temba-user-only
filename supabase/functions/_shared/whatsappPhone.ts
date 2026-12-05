/**
 * Phone helpers for the WhatsApp ticket delivery. Pure, no I/O.
 *
 * Output is E.164 ("+22670123456"). Burkina (+226) is the default country, like the checkout.
 * Burkina numbers have 8 digits and Moov numbers can start with 0 (01, 02, 03), so a leading
 * 0 is only dropped when it is a stray trunk 0 in front of 8 digits (same rule as toBfMsisdn).
 */

const MIN_INTL_DIGITS = 8;
const MAX_INTL_DIGITS = 15; // E.164 maximum

function bfLocalToE164(d: string): string | null {
  if (d.length === 8) return `+226${d}`;
  if (d.length === 9 && d.startsWith("0")) return `+226${d.slice(1)}`;
  if (d.startsWith("226")) {
    const local = d.slice(3);
    if (local.length === 8) return `+226${local}`;
    if (local.length === 9 && local.startsWith("0") && local[1] !== "0") return `+226${local.slice(1)}`;
  }
  // Several zeros typed in front of an 8-digit number.
  const z = d.replace(/^0+/, "");
  if (z.length === 8 && d.length > 8) return `+226${z}`;
  return null;
}

export function normalizeE164(raw: unknown, defaultCountryCode = "226"): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const hasPlus = text.startsWith("+");
  let d = text.replace(/\D/g, "");
  if (!d) return null;

  let international = hasPlus;
  if (!hasPlus && d.startsWith("00")) {
    d = d.slice(2);
    international = true;
  }

  if (international) {
    if (d.length < MIN_INTL_DIGITS || d.length > MAX_INTL_DIGITS) return null;
    if (d.startsWith("226")) return bfLocalToE164(d);
    return `+${d}`;
  }

  const cc = String(defaultCountryCode || "226").replace(/\D/g, "") || "226";
  if (cc === "226") return bfLocalToE164(d);
  // Another default country: drop trunk zeros and prefix.
  const national = d.replace(/^0+/, "");
  const full = `${cc}${national}`;
  if (full.length < MIN_INTL_DIGITS || full.length > MAX_INTL_DIGITS) return null;
  return `+${full}`;
}

/** WhatsApp Cloud API wants digits only in `to`. */
export function toWaId(e164: string): string {
  return e164.replace(/\D/g, "");
}

/** "+22670123456" -> "+226 70 •• •• 56" for logs. Never log a full number. */
export function maskE164(e164?: string | null): string {
  const d = String(e164 ?? "").replace(/\D/g, "");
  if (d.length < 6) return "";
  return `+${d.slice(0, 3)} ${d.slice(3, 5)} •• •• ${d.slice(-2)}`;
}
