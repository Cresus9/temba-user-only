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
  /** IANA timezone of the event. Missing → Africa/Ouagadougou. */
  timeZone?: string | null;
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
    timeZone: event.timezone || extra?.timeZone || null,
  };
}

/**
 * Rows that belong to the event's schedule span. COMPLETED days (auto-closed at
 * 04:00 the next morning) still count, so a multi-day event keeps its real final
 * day until it moves to past at 10:00 the next morning. Cancelled days do not.
 */
export function isScheduleEventDate(status?: string | null): boolean {
  if (isActiveEventDate(status)) return true;
  return String(status).trim().toLowerCase() === 'completed';
}

/** Build a span from the event's `event_dates` rows, attaching the final day's clocks. */
export function spanFromDateRows(event: Event, rows: ScheduleDateRow[] | null | undefined): ScheduleSpan {
  const active = (rows ?? []).filter((row) => isScheduleEventDate(row.status) && ymd(row.date));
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

/** Event timezone, defaulting to Africa/Ouagadougou (and for unknown IANA ids). */
export function eventTimeZone(timezone?: string | null): string {
  const tz = String(timezone || '').trim();
  if (!tz || tz === TZ) return TZ;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return TZ;
  }
}

/** "Today" (YYYY-MM-DD) on the event's own calendar. */
export function todayForEvent(event: { timezone?: string | null }, now: Date = new Date()): string {
  return calendarDayInZone(eventTimeZone(event.timezone), now);
}

function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Instant of a wall clock (`day` + hour:minute) in `timeZone`.
 * Africa/Ouagadougou is exactly `ouagaInstant` (UTC+0, no DST).
 */
export function zonedInstant(day: string, hour: number, minute: number, timeZone?: string | null): Date {
  const zone = eventTimeZone(timeZone);
  if (zone === TZ) return ouagaInstant(day, hour, minute, 0);
  const [year, month, date] = ymd(day).split('-').map(Number);
  const wall = Date.UTC(year, month - 1, date, hour, minute, 0);
  let instant = wall - zoneOffsetMs(wall, zone);
  const second = zoneOffsetMs(instant, zone);
  if (wall - second !== instant) instant = wall - second;
  return new Date(instant);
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
export function endOfFinalEvent(day: string, startTime?: string | null, endTime?: string | null, timeZone?: string | null): Date | null {
  const finalDay = ymd(day);
  if (!finalDay) return null;
  const end = parseClock(endTime);
  if (!end) return zonedInstant(addDays(finalDay, 1), 0, 0, timeZone);
  const start = parseClock(startTime);
  const overnight = Boolean(start && (end.hour < start.hour || (end.hour === start.hour && end.minute < start.minute)));
  const endDay = overnight ? addDays(finalDay, 1) : finalDay;
  return zonedInstant(endDay, end.hour, end.minute, timeZone);
}

/** First instant the event is delisted: end of the final day plus 12 hours. */
export function listingClosesAt(day: string, startTime?: string | null, endTime?: string | null, timeZone?: string | null): Date | null {
  const end = endOfFinalEvent(day, startTime, endTime, timeZone);
  return end ? new Date(end.getTime() + LISTING_GRACE_MS) : null;
}

/** True while `now` is still before end-of-final-day + 12 hours. */
export function isWithinListingWindow(
  day: string,
  now: Date | string = new Date(),
  startTime?: string | null,
  endTime?: string | null,
  timeZone?: string | null,
): boolean {
  const closes = listingClosesAt(day, startTime, endTime, timeZone);
  if (!closes) return true;
  return resolveNow(now).getTime() < closes.getTime();
}

/**
 * An event stays listed until 10:00 local time the day after its final day
 * (span.max = latest event_dates day, or events.date), in the event's timezone.
 * Purchases close earlier: each day stops being bookable at 04:00 the next morning.
 */
export function isPastSpan(span: ScheduleSpan, now: Date | string = new Date()): boolean {
  if (!span.max) return false;
  return !isBeforeEventPastCutoff(span.max, now, span.timeZone);
}

export function isLiveSpan(span: ScheduleSpan, today = calendarDayInZone()): boolean {
  if (!span.min || !span.max || !today) return false;
  const start = calendarDayTime(span.min);
  const end = calendarDayTime(span.max);
  const now = calendarDayTime(today);
  return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(now) && start < now && end >= now;
}

/**
 * Each event day (`event_dates` row, or `events.date` for a single-day event)
 * stops being bookable at 04:00 local time the next morning.
 */
export const EVENT_DAY_CUTOFF_HOUR = 4;

/** The whole event moves to past events at 10:00 local time the day after its final day. */
export const EVENT_PAST_CUTOFF_HOUR = 10;

/** First instant an event day is no longer bookable: 04:00 local on `day + 1`. */
export function eventDayClosesAt(day: string, timeZone?: string | null): Date | null {
  const d = ymd(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return zonedInstant(addDays(d, 1), EVENT_DAY_CUTOFF_HOUR, 0, timeZone);
}

/** True while an event day can still be booked (before 04:00 local the next morning). */
export function isEventDayBookable(
  day: string,
  now: Date | string = new Date(),
  timeZone?: string | null,
): boolean {
  const closes = eventDayClosesAt(day, timeZone);
  if (!closes) return true;
  return resolveNow(now).getTime() < closes.getTime();
}

/** First instant the event moves to past: 10:00 local on `finalDay + 1`. */
export function eventPastAt(finalDay: string, timeZone?: string | null): Date | null {
  const d = ymd(finalDay);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return zonedInstant(addDays(d, 1), EVENT_PAST_CUTOFF_HOUR, 0, timeZone);
}

/** True while `now` is before 10:00 local on the day after `finalDay`. */
export function isBeforeEventPastCutoff(
  finalDay: string,
  now: Date | string = new Date(),
  timeZone?: string | null,
): boolean {
  const at = eventPastAt(finalDay, timeZone);
  if (!at) return true;
  return resolveNow(now).getTime() < at.getTime();
}

/** Still listed after the final calendar day but before 10:00 local the next morning. */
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

export type CityKey = 'ouaga' | 'bobo' | 'abidjan' | 'newyork' | 'other' | (string & {});

/** Lowercase, accent-free, punctuation → spaces. */
export function normalizeCityText(value?: string | null): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const NEW_YORK_NAMES = new Set(['new york', 'new york city', 'nyc', 'ny', 'new york ny', 'new york city ny']);

export function isNewYorkName(value?: string | null): boolean {
  const n = normalizeCityText(value);
  if (!n) return false;
  if (NEW_YORK_NAMES.has(n)) return true;
  return /^(new york|new york city)( |$)/.test(n) || /(^| )nyc( |$)/.test(n);
}

function titleCaseCity(normalized: string): string {
  return normalized.replace(/(^| )([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

/** True for events located in the United States (country or US timezone). */
export function isUsEvent(event: Pick<Event, 'country_code' | 'timezone'>): boolean {
  if (String(event.country_code || '').toUpperCase() === 'US') return true;
  const tz = String(event.timezone || '');
  return US_EVENT_TIME_ZONES.has(tz) || tz.startsWith('America/Indiana/') || tz.startsWith('America/Kentucky/') || tz.startsWith('America/North_Dakota/');
}

const US_EVENT_TIME_ZONES = new Set([
  'America/New_York', 'America/Detroit', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Metlakatla',
  'America/Yakutat', 'America/Nome', 'America/Adak', 'America/Boise', 'America/Menominee',
  'Pacific/Honolulu', 'America/Puerto_Rico',
]);

export function cityKey(event: Event): CityKey {
  const blob = `${event.city ?? ''} ${event.location ?? ''}`.toLowerCase();
  if (blob.includes('abidjan')) return 'abidjan';
  if (blob.includes('bobo')) return 'bobo';
  if (blob.includes('ouaga') || blob.includes('palais des congr')) return 'ouaga';
  if (isNewYorkName(event.city) || (!normalizeCityText(event.city) && isNewYorkName(event.location))) return 'newyork';
  // Other US cities: a stable key from the city name ("Los Angeles" → "los angeles").
  const normalized = normalizeCityText(event.city);
  if (normalized && isUsEvent(event)) return normalized;
  return 'other';
}

export function cityName(key: ReturnType<typeof cityKey> | string): string {
  if (key === 'ouaga' || /ouaga/i.test(key)) return 'Ouagadougou';
  if (key === 'bobo' || /bobo/i.test(key)) return 'Bobo-Dioulasso';
  if (key === 'abidjan' || /abidjan/i.test(key)) return 'Abidjan';
  if (key === 'newyork' || isNewYorkName(key)) return 'New York';
  if (key && key !== 'other' && key === normalizeCityText(key)) return titleCaseCity(key);
  return key;
}

/** Display name for a raw `events.city` value ("NYC" → "New York"). */
export function displayCityName(city?: string | null): string {
  const raw = String(city || '').trim();
  if (!raw) return '';
  if (isNewYorkName(raw)) return 'New York';
  const key = cityKey({ city: raw } as Event);
  if (key === 'ouaga' || key === 'bobo' || key === 'abidjan') return cityName(key);
  return raw;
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

/**
 * "Today" for one event: the caller's `today` (Ouagadougou calendar) for
 * Africa/Ouagadougou events, otherwise the calendar day in the event's own zone.
 */
export function eventToday(event: { timezone?: string | null }, today: string = calendarDayInZone(), now: Date | string = new Date()): string {
  const zone = eventTimeZone(event.timezone);
  if (zone === TZ) return today;
  return calendarDayInZone(zone, resolveNow(now));
}

export function eventBadges(event: Event, span: ScheduleSpan, today = calendarDayInZone(), now: Date | string = new Date()): EventBadge[] {
  const out: EventBadge[] = [];
  if (event.is_permanent) {
    out.push({ kind: 'permanent', label: 'Ouvert toute l’année' });
    return out.slice(0, 2);
  }
  const day = eventToday(event, today, now);
  if (isLiveSpan(span, day) || isGraceSpan(span, day, now)) out.push({ kind: 'live', label: 'En cours' });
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
  const localDay = eventToday(event, today, now);
  if (isLiveSpan(span, localDay) || isGraceSpan(span, localDay, now)) {
    if (span.max === localDay) return 'En cours · dernier jour';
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

/**
 * Date line under a rail card poster. A running event already carries its status
 * once (the line is green), so it reads "Jusqu’au …" / "Dernier jour" instead of
 * repeating the "En cours" poster badge.
 */
export function cardWhenLabel(event: Event, span: ScheduleSpan, today = calendarDayInZone(), now: Date | string = new Date()): string {
  const label = whenLabel(event, span, today, now);
  if (label === 'En cours · dernier jour') return 'Dernier jour';
  const live = /^En cours · jusqu’au (.+)$/.exec(label);
  if (live) return `Jusqu’au ${live[1]}`;
  return label;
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

  const dayOfEvent = (e: Event) => eventToday(e, today, now);
  const groups: Array<AgendaGroup | null> = [
    take('live', 'En ce moment', '', (e, span) => isLiveSpan(span, dayOfEvent(e)) || isGraceSpan(span, dayOfEvent(e), now), (_e, span) => span.min),
    take('weekend', 'Ce week-end', '', (e, span) => {
      const bounds = eventTimeZone(e.timezone) === TZ ? weekend : weekendBounds(dayOfEvent(e));
      return overlaps(span, bounds.start, bounds.end);
    }, (e) => ymd(e.date)),
    take('next', 'La semaine prochaine', '', (e, span) => {
      const bounds = eventTimeZone(e.timezone) === TZ ? next : nextWeekBounds(dayOfEvent(e));
      return overlaps(span, bounds.start, bounds.end);
    }, (e) => ymd(e.date)),
    take('month', 'Plus tard ce mois-ci', '', (e, span) => {
      const day = dayOfEvent(e);
      const m = eventTimeZone(e.timezone) === TZ ? month : day.slice(0, 7);
      return ymd(e.date).startsWith(m) && (span.max >= day || isGraceSpan(span, day, now));
    }, (e) => ymd(e.date)),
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
