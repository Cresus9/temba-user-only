/**
 * eventGeo.ts — Geo & timezone utilities for Temba events.
 *
 * All helpers are pure functions so they work identically in the browser,
 * Supabase Edge Functions, and any future server-side rendering.
 *
 * Key principle: the browser's Intl API handles all timezone arithmetic.
 * No third-party tz library is needed — the IANA database is built into
 * every modern browser and Node.js ≥ 13.
 */

// ── Country metadata ──────────────────────────────────────────────────────

export interface CountryMeta {
  code: string;          // ISO 3166-1 alpha-2
  name: string;          // English display name
  nameFr: string;        // French display name
  flag: string;          // Emoji flag
  defaultTimezone: string; // IANA tz for the country's main city
  currency: string;      // ISO 4217 default currency
}

/** Supported countries for event listing — extend as you expand. */
export const SUPPORTED_COUNTRIES: CountryMeta[] = [
  {
    code: 'BF',
    name: 'Burkina Faso',
    nameFr: 'Burkina Faso',
    flag: '🇧🇫',
    defaultTimezone: 'Africa/Ouagadougou',
    currency: 'XOF',
  },
  {
    code: 'SN',
    name: 'Senegal',
    nameFr: 'Sénégal',
    flag: '🇸🇳',
    defaultTimezone: 'Africa/Dakar',
    currency: 'XOF',
  },
  {
    code: 'CI',
    name: "Côte d'Ivoire",
    nameFr: "Côte d'Ivoire",
    flag: '🇨🇮',
    defaultTimezone: 'Africa/Abidjan',
    currency: 'XOF',
  },
  {
    code: 'ML',
    name: 'Mali',
    nameFr: 'Mali',
    flag: '🇲🇱',
    defaultTimezone: 'Africa/Bamako',
    currency: 'XOF',
  },
  {
    code: 'FR',
    name: 'France',
    nameFr: 'France',
    flag: '🇫🇷',
    defaultTimezone: 'Europe/Paris',
    currency: 'EUR',
  },
  {
    code: 'BE',
    name: 'Belgium',
    nameFr: 'Belgique',
    flag: '🇧🇪',
    defaultTimezone: 'Europe/Brussels',
    currency: 'EUR',
  },
  {
    code: 'US',
    name: 'United States',
    nameFr: 'États-Unis',
    flag: '🇺🇸',
    defaultTimezone: 'America/New_York',
    currency: 'USD',
  },
  {
    code: 'CA',
    name: 'Canada',
    nameFr: 'Canada',
    flag: '🇨🇦',
    defaultTimezone: 'America/Toronto',
    currency: 'CAD',
  },
  {
    code: 'GB',
    name: 'United Kingdom',
    nameFr: 'Royaume-Uni',
    flag: '🇬🇧',
    defaultTimezone: 'Europe/London',
    currency: 'GBP',
  },
];

/** Quick lookup by country code. */
const COUNTRY_MAP = new Map<string, CountryMeta>(
  SUPPORTED_COUNTRIES.map((c) => [c.code, c])
);

export function getCountryMeta(code: string): CountryMeta | undefined {
  return COUNTRY_MAP.get(code?.toUpperCase());
}

/**
 * Returns the emoji flag for a country code.
 * Falls back to 🌍 for unknown codes.
 */
export function countryFlag(code?: string): string {
  if (!code) return '🌍';
  return COUNTRY_MAP.get(code.toUpperCase())?.flag ?? '🌍';
}

/**
 * Returns the French display name for a country code.
 * Falls back to the raw code.
 */
export function countryNameFr(code?: string): string {
  if (!code) return '';
  return COUNTRY_MAP.get(code.toUpperCase())?.nameFr ?? code;
}

/**
 * Returns true when the event is outside Burkina Faso — used to decide
 * whether to show the country badge on cards.
 */
export function isAbroadEvent(countryCode?: string): boolean {
  return !!countryCode && countryCode.toUpperCase() !== 'BF';
}

// ── Timezone-aware date formatting ────────────────────────────────────────

/**
 * Formats an event date string in the event's own timezone so that a Paris
 * buyer and an Ouaga buyer both see "20:00, heure de Paris" rather than a
 * browser-local time that may be wrong.
 *
 * @param isoDate  — date string from the DB (e.g. "2026-07-15")
 * @param time     — time string from the DB (e.g. "20:00:00" or "20:00")
 * @param timezone — IANA tz (e.g. "Europe/Paris")
 * @param locale   — display locale (default "fr-FR")
 */
export function formatEventDateTime(
  isoDate: string,
  time: string,
  timezone: string = 'Africa/Ouagadougou',
  locale: string = 'fr-FR'
): {
  date: string;       // e.g. "samedi 15 juillet 2026"
  time: string;       // e.g. "20:00"
  tzLabel: string;    // e.g. "heure de Paris"
  isoFull: string;    // e.g. "2026-07-15T20:00:00"
} {
  const timePart = (time || '').slice(0, 5) || '';
  const datePart = String(isoDate ?? '').split('T')[0];

  const tzLabel = formatTzLabel(timezone, locale);
  const dateLabel = formatCalendarDateFromParts(datePart, locale, timezone);

  return {
    date: dateLabel,
    time: timePart,
    tzLabel,
    isoFull: timePart ? `${datePart}T${timePart}:00` : datePart,
  };
}

/**
 * Short date label for cards — "15 juil." in the event timezone.
 */
export function shortDateLabel(
  isoDate: string,
  _timezone: string = 'Africa/Ouagadougou',
  locale: string = 'fr-FR'
): string {
  const datePart = String(isoDate ?? '').split('T')[0];
  return formatCalendarDateFromParts(datePart, locale, _timezone || 'Africa/Ouagadougou', {
    day: 'numeric',
    month: 'short',
  });
}

function formatCalendarDateFromParts(
  datePart: string,
  locale: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  },
): string {
  const [year, month, day] = datePart.split('-').map(Number);
  if (!year || !month || !day) return '';
  const anchor = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(anchor);
  } catch {
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(anchor);
  }
}

/**
 * Returns a human-readable timezone label.
 * e.g. "heure de Paris" or "Eastern Time (US)"
 */
function formatTzLabel(timezone: string, locale: string): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      timeZoneName: 'long',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? timezone;
  } catch {
    return timezone;
  }
}

// ── Location display helpers ──────────────────────────────────────────────

/**
 * Returns a compact location label for the event card.
 * - Same country as viewer (BF):  just show `location` field as-is
 * - Abroad:  "Paris · 🇫🇷"
 */
export function eventLocationLabel(event: {
  location: string;
  city?: string;
  country_code?: string;
}): { primary: string; badge: string | null } {
  const place = shortPlace(event.location, event.city).label;
  const abroad = isAbroadEvent(event.country_code);
  if (!abroad) {
    return { primary: place, badge: null };
  }
  return {
    primary: place,
    badge: countryFlag(event.country_code),
  };
}

/**
 * Sorts an array of events so that events from `priorityCountry` come first
 * (ordered by date), followed by all other events (also by date).
 * When `priorityCountry` is null/undefined the original date order is preserved.
 */
/**
 * Homepage “à la une”: soonest upcoming dates, then permanent attractions.
 * Never returns empty if the catalog has anything published.
 */
/** No `end_time` on this helper: listed until 12:00 the next Ouagadougou day. */
function stillListedDay(day: string, now: Date): boolean {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return false;
  return now.getTime() < Date.UTC(year, month - 1, date + 1, 12, 0, 0);
}

export function pickSpotlightEvents<
  T extends { id: string; date?: string | null; featured?: boolean; is_permanent?: boolean }
>(events: T[], limit: number, todayYmd: string, now: Date = new Date()): T[] {
  const dateKey = (e: T) => String(e.date ?? '').split('T')[0];
  const isPermanent = (e: T) => e.is_permanent === true;
  const isUpcomingDated = (e: T) => {
    if (isPermanent(e)) return false;
    const d = dateKey(e);
    if (!d) return false;
    return stillListedDay(d, now) || d >= todayYmd;
  };

  const byFeaturedThenDate = (a: T, b: T) => {
    const feat = Number(!!b.featured) - Number(!!a.featured);
    if (feat !== 0) return feat;
    return dateKey(a).localeCompare(dateKey(b));
  };

  const upcoming = events.filter(isUpcomingDated).sort(byFeaturedThenDate);
  const permanents = events
    .filter(isPermanent)
    .sort((a, b) => Number(!!b.featured) - Number(!!a.featured));
  const past = events
    .filter((e) => !isPermanent(e) && !isUpcomingDated(e))
    .sort((a, b) => dateKey(b).localeCompare(dateKey(a)));

  const seen = new Set<string>();
  const out: T[] = [];
  for (const e of [...upcoming, ...permanents, ...past]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

export function sortEventsByCountryPriority<T extends { date: string; country_code?: string }>(
  events: T[],
  priorityCountry: string | null | undefined
): T[] {
  if (!priorityCountry) return events;
  return [...events].sort((a, b) => {
    const aHome = (a.country_code ?? 'BF') === priorityCountry ? 0 : 1;
    const bHome = (b.country_code ?? 'BF') === priorityCountry ? 0 : 1;
    if (aHome !== bHome) return aHome - bHome;
    return new Date(a.date).getTime() - new Date(b.date).getTime();
  });
}

/**
 * Full display sort for category rows:
 *   1. Selected-country events before other-country events
 *   2. Within each group: upcoming (date ≥ today) before past events
 *   3. Upcoming: ascending by date (soonest first)
 *   4. Past: descending by date (most-recent past first)
 */
export function sortEventsForDisplay<T extends { date: string; country_code?: string }>(
  events: T[],
  priorityCountry: string | null | undefined
): T[] {
  const today = new Date().toISOString().split('T')[0];
  return [...events].sort((a, b) => {
    // 1. Country priority
    const aHome = priorityCountry && (a.country_code ?? 'BF') === priorityCountry ? 0 : 1;
    const bHome = priorityCountry && (b.country_code ?? 'BF') === priorityCountry ? 0 : 1;
    if (aHome !== bHome) return aHome - bHome;

    // 2. Upcoming before past
    const aUpcoming = a.date >= today ? 0 : 1;
    const bUpcoming = b.date >= today ? 0 : 1;
    if (aUpcoming !== bUpcoming) return aUpcoming - bUpcoming;

    // 3. Within upcoming: soonest first; within past: most-recent first
    const dir = aUpcoming === 0 ? 1 : -1;
    return dir * (new Date(a.date).getTime() - new Date(b.date).getTime());
  });
}

/**
 * Builds the full address string shown on the event detail page.
 * Priority: address > location, with city/country appended when available.
 */
export function fullAddressDisplay(event: {
  location: string;
  address?: string;
  city?: string;
  region?: string;
  country_code?: string;
}): string {
  const parts: string[] = [];
  if (event.address) {
    parts.push(event.address);
  } else {
    parts.push(event.location);
  }
  if (event.city && event.city !== event.location && event.city !== event.address) {
    parts.push(event.city);
  }
  if (event.region) parts.push(event.region);
  const country = getCountryMeta(event.country_code ?? 'BF');
  if (country && event.country_code !== 'BF') parts.push(country.nameFr);
  return parts.join(', ');
}

/** Venue name and city only. Drops street lines, regions, and GPS pairs. */
export function shortPlace(raw?: string | null, cityHint?: string | null): { venue: string; city: string; label: string } {
  let text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  text = text.replace(/,?\s*-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\s*$/g, '').trim();
  text = text.replace(/\s+-?\d{1,3}\.\d{3,}\s+-?\d{1,3}\.\d{3,}\s*$/g, '').trim();
  text = text.replace(/,?\s*burkina faso\s*$/i, '').trim();
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  const cityFromParts = parts.find((part) => /^(ouagadougou|bobo-dioulasso|bobo dioulasso|abidjan|dakar)$/i.test(part)) ?? '';
  const city = (cityHint || cityFromParts).trim();
  const venue = (parts[0] || text).trim();
  const includesCity = Boolean(city) && venue.toLowerCase().includes(city.toLowerCase());
  const label = [venue, includesCity ? '' : city].filter(Boolean).join(' · ');
  return { venue: venue || 'Lieu', city, label: label || venue || 'Lieu' };
}

/** Drop a parenthetical city already shown beside the place, without changing stored data. */
export function displayVenue(raw?: string | null, cityHint?: string | null): { venue: string; city: string; label: string } {
  const stripped = String(raw ?? '')
    .replace(/\s*\(([^)]*(ouaga|bobo|abidjan|dakar)[^)]*)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return shortPlace(stripped, cityHint);
}

export function mapsSearchUrl(label: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(label)}`;
}
