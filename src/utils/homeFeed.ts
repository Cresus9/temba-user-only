import type { Event } from '../types/event';
import { calendarDayInZone, parseLocalDate } from './formatters';
import { eventPricePresentation } from './labels';
import {
  addDays,
  dedupeEvents,
  isPastSpan,
  spanFor,
  weekdayIndex,
  ymd,
  type ScheduleSpan,
} from './eventDisplay';

const DAY_SHORT = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];

function stillListed(event: Event, spans: Map<string, ScheduleSpan>, now: Date | string = new Date()): boolean {
  if (event.is_permanent) return true;
  return !isPastSpan(spans.get(event.id) ?? spanFor(event), now);
}

/** À la une: currently featured, non-permanent, still listed (including the 12h grace window). */
export function onlyFeaturedEvents(
  events: Event[],
  spans: Map<string, ScheduleSpan>,
  now: Date | string = new Date(),
): Event[] {
  return events.filter((event) => {
    if (event.featured !== true || event.is_permanent) return false;
    return stillListed(event, spans, now);
  });
}

/**
 * Homepage “À la une” hero.
 * `running` covers multi-day events whose primary `events.date` is already past
 * while a later active `event_dates` day is still inside the 12h listing window.
 */
export function selectHomeHeroEvents(
  events: Event[],
  running: Event[],
  permanent: Event[],
  spans: Map<string, ScheduleSpan>,
  now: Date | string = new Date(),
  limit = 2,
): Event[] {
  const pool = dedupeEvents([...events, ...running, ...permanent]);
  const flagged = pool.filter((event) => event.featured && stillListed(event, spans, now));
  const list = (flagged.length ? flagged : pool.filter((event) => event.image_url && stillListed(event, spans, now))).slice(0, limit);
  return list.sort((a, b) => {
    if (Boolean(a.is_permanent) !== Boolean(b.is_permanent)) return a.is_permanent ? 1 : -1;
    return String(a.date || '').localeCompare(String(b.date || ''));
  });
}

/** Sale announced but not open yet. Never treats a missing or 0 price as free. */
export function isSaleSoon(event: Event, now = new Date()): boolean {
  if (eventPricePresentation(event).tone === 'soon') return true;
  const raw = event.sales_start_date;
  if (!raw) return false;
  const text = String(raw);
  const start = text.includes('T') ? new Date(text) : parseLocalDate(text.split('T')[0]);
  return !Number.isNaN(start.getTime()) && start.getTime() > now.getTime();
}

export function nextSevenDays(today = calendarDayInZone()): { key: string; label: string; date: number }[] {
  return Array.from({ length: 7 }, (_, index) => {
    const key = addDays(today, index);
    const day = Number(key.slice(8, 10));
    return {
      key,
      label: index === 0 ? 'Auj.' : DAY_SHORT[weekdayIndex(key)],
      date: day,
    };
  });
}

export function runsOnDay(event: Event, span: ScheduleSpan, day: string): boolean {
  if (span.dates.includes(day) || ymd(event.date) === day) return true;
  // Same inclusive window as overlaps(), so a multi-day event listed only by
  // its endpoints still appears on the days in between.
  return Boolean(span.min && span.max && day >= span.min && day <= span.max);
}

export function newestFirst(events: Event[], limit = 8): Event[] {
  return [...events]
    .filter((event) => event.created_at)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, limit);
}

/** A second-city concerts rail. Hidden when the visitor already sees every city. */
export function secondConcertCity(
  selectedCity: string,
): { key: 'ouaga' | 'bobo'; name: string } | null {
  if (!selectedCity || selectedCity === 'Toutes les villes') return null;
  if (selectedCity === 'Ouagadougou') return { key: 'bobo', name: 'Bobo-Dioulasso' };
  return { key: 'ouaga', name: 'Ouagadougou' };
}
