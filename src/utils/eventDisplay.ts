import type { Event } from '../types/event';
import { calendarDayInZone, formatCalendarDate, formatEventTime, parseLocalDate } from './formatters';
import { SHOW_FREE_FROM_ZERO_PRICE } from './labels';
import { shortPlace } from './eventGeo';

export interface ScheduleSpan {
  dates: string[];
  min: string;
  max: string;
  /** Start clock of the final day (`HH:MM`), used to detect overnight `end_time`. */
  startTime?: string | null;
  /** End clock of the final day (`HH:MM`). Missing → end of day is next midnight. */
  endTime?: string | null;
}

export interface ScheduleDateRow {
  date: string;
  start_time?: string | null;
  end_time?: string | null;
  status?: string | null;
}

/** Late-night buyers keep 12 hours after the show ends. */
export const LISTING_GRACE_MS = 12 * 60 * 60 * 1000;

export type BadgeKind = 'live' | 'dates' | 'past' | 'featured' | 'permanent' | 'free';

export interface EventBadge {
  kind: BadgeKind;
  label: string;
}

const TZ = 'Africa/Ouagadougou';

export function ymd(iso?: string | null): string {
  return String(iso || '').split('T')[0];
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = ymd(iso).split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function weekdayIndex(iso: string): number {
  const [y, m, d] = ymd(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Saturday–Sunday around today, in the Ouagadougou calendar. */
export function weekendBounds(today = calendarDayInZone()): { start: string; end: string } {
  const dow = weekdayIndex(today);
  const toSat = dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow;
  const start = addDays(today, toSat);
  return { start, end: addDays(start, 1) };
}

export function nextWeekBounds(today = calendarDayInZone()): { start: string; end: string } {
  const { end } = weekendBounds(today);
  const start = addDays(end, 1);
  return { start, end: addDays(start, 6) };
}

export function spanFor(event: Event, extra?: ScheduleSpan | null): ScheduleSpan {
  const fromTable = extra?.dates.filter(Boolean) ?? [];
  const own = ymd(event.date);
  const dates = [...new Set([...fromTable, own].filter(Boolean))].sort();
  const min = dates[0] || '';
  const max = dates[dates.length - 1] || '';
  const extraMax = extra?.max || [...fromTable].sort().at(-1) || '';
  const timesApply = Boolean(extra && (!extraMax || extraMax === max));
  return {
    dates,
    min,
    max,
    startTime: timesApply ? extra?.startTime ?? event.time ?? null : event.time ?? null,
    endTime: timesApply ? extra?.endTime ?? null : null,
  };
}

/** Build a span from ACTIVE `event_dates` rows, attaching the final day's clocks. */
export function spanFromDateRows(event: Event, rows: ScheduleDateRow[] | null | undefined): ScheduleSpan {
  const active = (rows ?? []).filter((row) => isActiveEventDate(row.status) && ymd(row.date));
  const dates = active.map((row) => ymd(row.date));
  const span = spanFor(event, dates.length ? { dates, min: '', max: '' } : null);
  const finalRow = [...active]
    .filter((row) => ymd(row.date) === span.max)
    .sort((a, b) => String(a.end_time || '').localeCompare(String(b.end_time || '')))
    .at(-1);
  if (!finalRow) return span;
  return {
    ...span,
    startTime: finalRow.start_time || event.time || null,
    endTime: finalRow.end_time || null,
  };
}

/** Compare calendar days with parseLocalDate so YYYY-MM-DD never shifts via UTC. */
function calendarDayTime(day: string): number {
  return parseLocalDate(ymd(day)).getTime();
}

function parseClock(time?: string | null): { hour: number; minute: number } | null {
  const match = String(time || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/**
 * Instant in Africa/Ouagadougou (UTC+0, no DST). Parts are explicit so
 * `YYYY-MM-DD` never goes through `new Date("YYYY-MM-DD")`.
 */
export function ouagaInstant(day: string, hour = 0, minute = 0, second = 0, ms = 0): Date {
  const [year, month, date] = ymd(day).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date, hour, minute, second, ms));
}

/** Accept a Date, an Ouaga local ISO clock, or a calendar day (start of that day). */
export function resolveNow(now: Date | string = new Date()): Date {
  if (now instanceof Date) return now;
  const text = String(now || '').trim();
  if (!text) return new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return ouagaInstant(text, 0, 0, 0);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (match) return ouagaInstant(match[1], Number(match[2]), Number(match[3]), Number(match[4] || 0));
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/**
 * When the final day actually ends, in Ouagadougou time.
 * `end_time` earlier than `start_time` is the next calendar morning.
 * No `end_time` → next midnight (`00:00` of finalDay + 1).
 */
export function endOfFinalEvent(day: string, startTime?: string | null, endTime?: string | null): Date | null {
  const finalDay = ymd(day);
  if (!finalDay) return null;
  const end = parseClock(endTime);
  if (!end) return ouagaInstant(addDays(finalDay, 1), 0, 0, 0);
  const start = parseClock(startTime);
  const overnight = Boolean(start && (end.hour < start.hour || (end.hour === start.hour && end.minute < start.minute)));
  const endDay = overnight ? addDays(finalDay, 1) : finalDay;
  return ouagaInstant(endDay, end.hour, end.minute, 0);
}

/** First instant the event is delisted: end of the final day plus 12 hours. */
export function listingClosesAt(day: string, startTime?: string | null, endTime?: string | null): Date | null {
  const end = endOfFinalEvent(day, startTime, endTime);
  return end ? new Date(end.getTime() + LISTING_GRACE_MS) : null;
}

/** True while `now` is still before end-of-final-day + 12 hours. */
export function isWithinListingWindow(
  day: string,
  now: Date | string = new Date(),
  startTime?: string | null,
  endTime?: string | null,
): boolean {
  const closes = listingClosesAt(day, startTime, endTime);
  if (!closes) return true;
  return resolveNow(now).getTime() < closes.getTime();
}

/**
 * An event stays listed and purchasable until 12 hours after its final end.
 * Single-day without `end_time`: through 12:00 the next Ouagadougou day.
 * Multi-day: measured from span.max (latest active event_dates day, or events.date).
 */
export function isPastSpan(span: ScheduleSpan, now: Date | string = new Date()): boolean {
  if (!span.max) return false;
  return !isWithinListingWindow(span.max, now, span.startTime, span.endTime);
}

export function isLiveSpan(span: ScheduleSpan, today = calendarDayInZone()): boolean {
  if (!span.min || !span.max || !today) return false;
  const start = calendarDayTime(span.min);
  const end = calendarDayTime(span.max);
  const now = calendarDayTime(today);
  return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(now) && start < now && end >= now;
}

/** Still inside the 12h grace window after the final calendar day. */
export function isGraceSpan(span: ScheduleSpan, today = calendarDayInZone(), now: Date | string = new Date()): boolean {
  if (!span.max || !today) return false;
  return span.max < today && !isPastSpan(span, now);
}

/** Public listings keep ACTIVE event_dates; missing status is treated as active. */
export function isActiveEventDate(status?: string | null): boolean {
  if (status == null || String(status).trim() === '') return true;
  return String(status).toLowerCase() === 'active';
}

export function overlaps(span: ScheduleSpan, start: string, end: string): boolean {
  return span.dates.some((day) => day >= start && day <= end) || (span.min <= end && span.max >= start && Boolean(span.min));
}

export function cityKey(event: Event): 'ouaga' | 'bobo' | 'abidjan' | 'other' {
  const blob = `${event.city ?? ''} ${event.location ?? ''}`.toLowerCase();
  if (blob.includes('abidjan')) return 'abidjan';
  if (blob.includes('bobo')) return 'bobo';
  if (blob.includes('ouaga') || blob.includes('palais des congr')) return 'ouaga';
  return 'other';
}

export function cityName(key: ReturnType<typeof cityKey> | string): string {
  if (key === 'ouaga' || /ouaga/i.test(key)) return 'Ouagadougou';
  if (key === 'bobo' || /bobo/i.test(key)) return 'Bobo-Dioulasso';
  if (key === 'abidjan' || /abidjan/i.test(key)) return 'Abidjan';
  return key;
}

export type CategoryKind = 'concert' | 'festival' | 'cinema' | 'sport' | 'attraction' | 'other';

export function categoryKind(name?: string | null): CategoryKind {
  const n = (name || '').toLowerCase();
  if (n.includes('concert') || n.includes('music')) return 'concert';
  if (n.includes('festival')) return 'festival';
  if (n.includes('cin') || n.includes('cinema')) return 'cinema';
  if (n.includes('sport') || n.includes('football') || n.includes('match')) return 'sport';
  if (n.includes('attract')) return 'attraction';
  return 'other';
}

export function eventBadges(event: Event, span: ScheduleSpan, today = calendarDayInZone(), now: Date | string = new Date()): EventBadge[] {
  const out: EventBadge[] = [];
  if (event.is_permanent) {
    out.push({ kind: 'permanent', label: 'Ouvert toute l’année' });
    return out.slice(0, 2);
  }
  if (isLiveSpan(span, today) || isGraceSpan(span, today, now)) out.push({ kind: 'live', label: 'En cours' });
  else if (isPastSpan(span, now)) out.push({ kind: 'past', label: 'Terminé' });
  if (span.dates.length > 1 && !isPastSpan(span, now)) {
    out.push({ kind: 'dates', label: `${span.dates.length} dates` });
  }
  if (event.featured && !isPastSpan(span, now)) out.push({ kind: 'featured', label: 'À la une' });
  if (SHOW_FREE_FROM_ZERO_PRICE && event.price === 0) out.push({ kind: 'free', label: 'Invitation' });
  return out.slice(0, 2);
}

export function whenLabel(event: Event, span: ScheduleSpan, today = calendarDayInZone(), now: Date | string = new Date()): string {
  if (event.is_permanent) return 'Ouvert tous les jours';
  if (!span.min) return 'Date à confirmer';
  const tz = event.timezone || TZ;
  if (isLiveSpan(span, today) || isGraceSpan(span, today, now)) {
    if (span.max === today) return 'En cours · dernier jour';
    const end = formatCalendarDate(span.max, { weekday: 'short', day: 'numeric', month: 'short' }, tz);
    return `En cours · jusqu’au ${end}`;
  }
  if (span.min !== span.max) {
    const a = formatCalendarDate(span.min, { weekday: 'short', day: 'numeric', month: 'short' }, tz);
    const b = formatCalendarDate(span.max, { weekday: 'short', day: 'numeric', month: 'short' }, tz);
    return `${a} → ${b}`;
  }
  const day = formatCalendarDate(span.min, { weekday: 'short', day: 'numeric', month: 'short' }, tz);
  const time = formatEventTime(event.time);
  return time ? `${day} · ${time}` : day;
}

export function placeLabel(event: Event): string {
  const place = shortPlace(event.location, event.city);
  if (place.label) return place.label;
  if (event.city) return `${event.city} · lieu communiqué bientôt`;
  return 'Lieu communiqué bientôt';
}

export function dedupeEvents(events: Event[]): Event[] {
  const byKey = new Map<string, Event>();
  for (const event of events) {
    const key = `${event.title.trim().toLowerCase()}|${ymd(event.date)}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, event);
      continue;
    }
    const prevScore = (prev.featured ? 2 : 0) + (prev.ticket_types?.length ?? 0);
    const nextScore = (event.featured ? 2 : 0) + (event.ticket_types?.length ?? 0);
    if (nextScore > prevScore) byKey.set(key, event);
  }
  return [...byKey.values()];
}

export function listedPrice(event: {
  price?: number | null;
  ticket_types?: { price?: number | null; sales_enabled?: boolean | null }[] | null;
}): number | null {
  const opened = (event.ticket_types ?? []).filter(
    (ticket) => ticket.sales_enabled === true && Number(ticket.price) > 0,
  );
  if (opened.length) return Math.min(...opened.map((ticket) => Number(ticket.price)));
  if (event.ticket_types && event.ticket_types.length > 0) return null;
  const fallback = Number(event.price ?? NaN);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : null;
}

export function thisWeekBounds(today = calendarDayInZone()): { start: string; end: string } {
  const dow = weekdayIndex(today);
  const mondayOffset = dow === 0 ? -6 : 1 - dow;
  const start = addDays(today, mondayOffset);
  return { start, end: addDays(start, 6) };
}

export function prefersDataSaver(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return Boolean(connection?.saveData);
}

export interface DayGroup {
  date: string;
  label: string;
  events: Event[];
}

export interface AgendaGroup {
  id: string;
  title: string;
  hint: string;
  days: DayGroup[];
}

export function groupAgenda(events: Event[], spans: Map<string, ScheduleSpan>, today = calendarDayInZone(), now: Date | string = new Date()): AgendaGroup[] {
  const weekend = weekendBounds(today);
  const next = nextWeekBounds(today);
  const month = today.slice(0, 7);
  const used = new Set<string>();
  const take = (id: string, title: string, hint: string, match: (event: Event, span: ScheduleSpan) => boolean, dayOf: (event: Event, span: ScheduleSpan) => string) => {
    const picked = events.filter((event) => {
      if (used.has(event.id) || event.is_permanent) return false;
      const span = spans.get(event.id) ?? spanFor(event);
      return match(event, span);
    });
    if (!picked.length) return null;
    picked.forEach((event) => used.add(event.id));
    const byDay = new Map<string, Event[]>();
    picked.forEach((event) => {
      const span = spans.get(event.id) ?? spanFor(event);
      const day = dayOf(event, span) || span.min;
      const list = byDay.get(day) ?? [];
      list.push(event);
      byDay.set(day, list);
    });
    const days = [...byDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, list]) => ({
        date,
        label: date ? formatCalendarDate(date, { weekday: 'long', day: 'numeric', month: 'long' }, TZ) : '',
        events: list,
      }));
    return { id, title, hint, days };
  };

  const groups: Array<AgendaGroup | null> = [
    take('live', 'En ce moment', '', (_e, span) => isLiveSpan(span, today) || isGraceSpan(span, today, now), (_e, span) => span.min),
    take('weekend', 'Ce week-end', '', (_e, span) => overlaps(span, weekend.start, weekend.end), (e) => ymd(e.date)),
    take('next', 'La semaine prochaine', '', (_e, span) => overlaps(span, next.start, next.end), (e) => ymd(e.date)),
    take('month', 'Plus tard ce mois-ci', '', (e, span) => ymd(e.date).startsWith(month) && (span.max >= today || isGraceSpan(span, today, now)), (e) => ymd(e.date)),
  ];

  const later = events.filter((event) => !used.has(event.id) && !event.is_permanent && !isPastSpan(spans.get(event.id) ?? spanFor(event), now));
  const byMonth = new Map<string, Event[]>();
  later.forEach((event) => {
    const key = ymd(event.date).slice(0, 7) || 'sans-date';
    const list = byMonth.get(key) ?? [];
    list.push(event);
    byMonth.set(key, list);
  });
  [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([key, list]) => {
    const label = key === 'sans-date'
      ? 'Date à confirmer'
      : formatCalendarDate(`${key}-01`, { month: 'long', year: 'numeric' }, TZ);
    const days = new Map<string, Event[]>();
    list.forEach((event) => {
      const day = ymd(event.date);
      const bucket = days.get(day) ?? [];
      bucket.push(event);
      days.set(day, bucket);
    });
    groups.push({
      id: key,
      title: label.charAt(0).toUpperCase() + label.slice(1),
      hint: '',
      days: [...days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, eventsInDay]) => ({
        date,
        label: date ? formatCalendarDate(date, { weekday: 'long', day: 'numeric', month: 'long' }, TZ) : '',
        events: eventsInDay,
      })),
    });
  });

  return groups.filter((group): group is AgendaGroup => Boolean(group && group.days.length));
}
