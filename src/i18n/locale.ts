export type Locale = 'fr' | 'en';

export const LOCALES: Locale[] = ['fr', 'en'];

/** Explicit choice only. The legacy `locale` key was force-written to 'fr' on every visit, so it is not a choice. */
export const LOCALE_STORAGE_KEY = 'temba_locale';

export const US_TIMEZONES = new Set([
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
]);

export function isLocale(value: unknown): value is Locale {
  return value === 'fr' || value === 'en';
}

export interface LocaleSignals {
  search?: string | null;
  stored?: string | null;
  languages?: readonly string[] | null;
  timeZone?: string | null;
}

export interface DetectedLocale {
  locale: Locale;
  /** True when the URL explicitly asked for a language (saved as the visitor's choice). */
  fromUrl: boolean;
}

/** Silent detection: ?lang= → saved choice → English browser or US timezone → French. */
export function detectLocale(signals: LocaleSignals): DetectedLocale {
  const param = new URLSearchParams(signals.search ?? '').get('lang')?.trim().toLowerCase();
  if (isLocale(param)) return { locale: param, fromUrl: true };
  if (isLocale(signals.stored)) return { locale: signals.stored, fromUrl: false };
  const languages = signals.languages ?? [];
  const primary = languages.find((lang) => typeof lang === 'string' && lang.trim());
  if (primary && primary.trim().toLowerCase().startsWith('en')) return { locale: 'en', fromUrl: false };
  if (signals.timeZone && US_TIMEZONES.has(signals.timeZone)) return { locale: 'en', fromUrl: false };
  return { locale: 'fr', fromUrl: false };
}

export function readBrowserSignals(): LocaleSignals {
  if (typeof window === 'undefined') return {};
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    stored = null;
  }
  let timeZone: string | null = null;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    timeZone = null;
  }
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const languages = nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
  return { search: window.location?.search ?? '', stored, languages, timeZone };
}

export function saveLocaleChoice(locale: Locale) {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    window.localStorage.setItem('locale', locale);
  } catch {
    /* storage unavailable */
  }
}

let activeLocale: Locale = 'fr';

export function getActiveLocale(): Locale {
  return activeLocale;
}

export function setActiveLocale(locale: Locale) {
  activeLocale = locale;
}

/** BCP 47 tag for Intl date/number formatting in the active UI language. */
export function dateLocale(): 'fr-FR' | 'en-US' {
  return activeLocale === 'en' ? 'en-US' : 'fr-FR';
}
