import type { Event } from '../types/event';
import { cityKey, displayCityName } from './eventDisplay';

/** Remembers the visitor's manual city pick on the home page. */
export const HOME_CITY_STORAGE_KEY = 'temba_home_city';
export const ALL_CITIES = 'Toutes les villes';
export const DEFAULT_HOME_CITY = 'Ouagadougou';
export const NEW_YORK = 'New York';

/** Cities always offered in the home city selector (same order as before, plus New York). */
export const BASE_HOME_CITIES = ['Ouagadougou', 'Bobo-Dioulasso', 'Abidjan', NEW_YORK] as const;

const US_VISITOR_TIME_ZONES = new Set([
  'America/New_York',
  'America/Detroit',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'America/Juneau',
  'America/Sitka',
  'America/Metlakatla',
  'America/Yakutat',
  'America/Nome',
  'America/Adak',
  'America/Boise',
  'America/Menominee',
  'Pacific/Honolulu',
  'America/Puerto_Rico',
  'America/St_Thomas',
  // Legacy aliases still reported by some browsers.
  'US/Eastern',
  'US/Central',
  'US/Mountain',
  'US/Pacific',
  'US/Alaska',
  'US/Hawaii',
  'US/Arizona',
]);

/** True when an IANA timezone belongs to the United States (no GPS, no permission prompt). */
export function isUsTimeZone(timeZone?: string | null): boolean {
  const tz = String(timeZone || '').trim();
  if (!tz) return false;
  return (
    US_VISITOR_TIME_ZONES.has(tz) ||
    tz.startsWith('America/Indiana/') ||
    tz.startsWith('America/Kentucky/') ||
    tz.startsWith('America/North_Dakota/')
  );
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

export function readSavedHomeCity(storage?: Pick<Storage, 'getItem'> | null): string | null {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    const value = store?.getItem(HOME_CITY_STORAGE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

export function saveHomeCity(city: string, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    store?.setItem(HOME_CITY_STORAGE_KEY, city);
  } catch {
    /* storage unavailable (private mode): the pick simply does not persist */
  }
}

/** True when at least one listed event is in New York (NYC / New York City included). */
export function hasNewYorkEvents(events: Array<Pick<Event, 'city' | 'location'> & Partial<Event>>): boolean {
  return events.some((event) => cityKey(event as Event) === 'newyork');
}

/**
 * Initial home city.
 * - A saved manual pick always wins.
 * - US-timezone visitors: New York when New York events are listed, otherwise all cities
 *   (never an empty page). While events are still loading, all cities.
 * - Everyone else: Ouagadougou, exactly as before.
 */
export function resolveInitialHomeCity(opts: {
  saved?: string | null;
  timeZone?: string | null;
  eventsLoaded: boolean;
  hasNewYork: boolean;
}): string {
  if (opts.saved) return opts.saved;
  if (isUsTimeZone(opts.timeZone)) {
    if (!opts.eventsLoaded) return ALL_CITIES;
    return opts.hasNewYork ? NEW_YORK : ALL_CITIES;
  }
  return DEFAULT_HOME_CITY;
}

/** Selector options: base cities, then any other published event city, then "Toutes les villes". */
export function homeCityOptions(events: Array<Pick<Event, 'city'>>, base: readonly string[] = BASE_HOME_CITIES): string[] {
  const options = [...base];
  const seen = new Set(options.map((city) => city.toLowerCase()));
  const extra = new Set<string>();
  events.forEach((event) => {
    const name = displayCityName(event.city);
    if (!name || seen.has(name.toLowerCase())) return;
    extra.add(name);
  });
  return [...options, ...[...extra].sort((a, b) => a.localeCompare(b, 'fr')), ALL_CITIES];
}
