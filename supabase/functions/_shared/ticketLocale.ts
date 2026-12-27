/**
 * Currency and timezone labels for ticket emails and PDFs.
 * XOF / missing currency and Africa/Ouagadougou / missing timezone keep the
 * exact historical output ("2 000 FCFA", "Heure de Ouagadougou").
 */

const OUAGA_LABEL_ZONES = new Set([
  "",
  "Africa/Ouagadougou",
  // Same UTC+0 clock; these events have always shown "Heure de Ouagadougou".
  "Africa/Abidjan",
  "Africa/Dakar",
  "Africa/Bamako",
]);

export function normalizeCurrency(currency?: string | null): string {
  const code = String(currency || "").trim().toUpperCase();
  return code || "XOF";
}

/** Historical FCFA formatting, unchanged. */
export function fcfa(amount: number) {
  const n = Math.round(Number(amount) || 0);
  const formatted = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })
    .format(n)
    .replace(/[\u00a0\u202f]/g, "\u202f");
  return `${formatted}\u00a0FCFA`;
}

function twoDecimals(amount: number) {
  const n = Number(amount) || 0;
  const [whole, frac] = Math.abs(n).toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${n < 0 ? "-" : ""}${grouped}.${frac}`;
}

/** XOF → "2 000 FCFA"; USD → "$200.00" / "$19.99"; EUR → "€19.99"; other → "19.99 GBP". */
export function formatTicketMoney(amount: number, currency?: string | null): string {
  const code = normalizeCurrency(currency);
  if (code === "XOF") return fcfa(amount);
  if (code === "USD") return `$${twoDecimals(amount)}`;
  if (code === "EUR") return `€${twoDecimals(amount)}`;
  return `${twoDecimals(amount)} ${code}`;
}

const ZONE_LABELS: Record<string, string> = {
  "America/New_York": "Heure de New York (ET)",
  "America/Detroit": "Heure de New York (ET)",
  "America/Chicago": "Heure de Chicago (CT)",
  "America/Denver": "Heure de Denver (MT)",
  "America/Phoenix": "Heure de Phoenix (MT)",
  "America/Los_Angeles": "Heure de Los Angeles (PT)",
  "America/Anchorage": "Heure d'Anchorage (AKT)",
  "Pacific/Honolulu": "Heure d'Honolulu (HT)",
  "America/Toronto": "Heure de Toronto (ET)",
  "Europe/Paris": "Heure de Paris",
  "Europe/Brussels": "Heure de Bruxelles",
  "Europe/London": "Heure de Londres",
};

/** "Heure de Ouagadougou" for Burkina / West Africa events, otherwise the event's own zone. */
export function ticketTimezoneLabel(timezone?: string | null): string {
  const tz = String(timezone || "").trim();
  if (OUAGA_LABEL_ZONES.has(tz)) return "Heure de Ouagadougou";
  if (ZONE_LABELS[tz]) return ZONE_LABELS[tz];
  const city = (tz.split("/").pop() || tz).replace(/_/g, " ");
  return `Heure de ${city}`;
}

/** Short zone name used in "payé le … (Ouagadougou)". */
export function ticketTimezoneShortName(timezone?: string | null): string {
  const tz = String(timezone || "").trim();
  if (OUAGA_LABEL_ZONES.has(tz)) return "Ouagadougou";
  if (tz === "America/New_York" || tz === "America/Detroit") return "New York";
  return (tz.split("/").pop() || tz).replace(/_/g, " ");
}

/** Valid IANA zone for formatting, defaulting to Africa/Ouagadougou. */
export function ticketTimeZone(timezone?: string | null): string {
  const tz = String(timezone || "").trim();
  if (!tz) return "Africa/Ouagadougou";
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: tz });
    return tz;
  } catch {
    return "Africa/Ouagadougou";
  }
}
