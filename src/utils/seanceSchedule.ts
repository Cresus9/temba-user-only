/**
 * Multi-date / cinema séance helpers for the buyer event page.
 * Calendar days stay YYYY-MM-DD and are never parsed with `new Date("YYYY-MM-DD")`.
 */
import { formatEventTime } from './formatters';
import { isEventDayBookable, ymd } from './eventDisplay';

export interface ScheduleSlot {
  id: string;
  date: string;
  start_time: string;
  end_time?: string | null;
  status?: string | null;
  capacity?: number | null;
  tickets_sold?: number | null;
}

export function slotDay(row: Pick<ScheduleSlot, 'date'>): string {
  return ymd(row.date);
}

export function isSlotSoldOut(row: ScheduleSlot): boolean {
  const status = (row.status || '').toLowerCase();
  if (status === 'sold_out' || status === 'cancelled') return true;
  if (row.capacity != null && Number(row.tickets_sold) >= Number(row.capacity)) return true;
  return false;
}

/** Past = at or after 04:00 local time the morning after the slot's day. */
export function isSlotPast(row: ScheduleSlot, now: Date | string = new Date(), timeZone?: string | null): boolean {
  if (String(row.status || '').trim().toLowerCase() === 'completed') return true;
  return !isEventDayBookable(slotDay(row), now, timeZone);
}

export function isSlotUnavailable(row: ScheduleSlot, now: Date | string = new Date()): boolean {
  return isSlotSoldOut(row) || isSlotPast(row, now);
}

/** Upcoming séances, including sold-out ones, until 04:00 local the next morning. Past rows drop out. */
export function upcomingSlots<T extends ScheduleSlot>(rows: T[], now: Date | string = new Date(), timeZone?: string | null): T[] {
  return rows.filter((row) => !isSlotPast(row, now, timeZone));
}

export function groupSlotsByDay<T extends ScheduleSlot>(rows: T[]): { day: string; slots: T[] }[] {
  const order: string[] = [];
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const day = slotDay(row);
    if (!day) continue;
    if (!map.has(day)) {
      map.set(day, []);
      order.push(day);
    }
    map.get(day)!.push(row);
  }
  return order.map((day) => ({
    day,
    slots: [...(map.get(day) || [])].sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || ''))),
  }));
}

/** True when at least one calendar day has two or more séances (cinema-style). */
export function hasMultipleShowtimes(rows: ScheduleSlot[]): boolean {
  return groupSlotsByDay(rows).some((group) => group.slots.length > 1);
}

export function uniqueShowtimes(rows: ScheduleSlot[]): string[] {
  return [...new Set(rows.map((row) => formatEventTime(row.start_time)).filter(Boolean))].sort();
}

/** "18h30" from "18:30:00". Whole hours stay "18h". */
export function formatShowtime(time?: string | null): string {
  const clock = formatEventTime(time);
  if (!clock) return '';
  const [hour, minute] = clock.split(':');
  return `${Number(hour)}h${minute}`;
}

export function formatShowtimeList(rows: ScheduleSlot[]): string {
  const labels = uniqueShowtimes(rows).map((time) => formatShowtime(time)).filter(Boolean);
  if (labels.length <= 1) return labels[0] || '';
  if (labels.length === 2) return `${labels[0]} et ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} et ${labels[labels.length - 1]}`;
}

export function firstOpenSlot<T extends ScheduleSlot>(rows: T[], now: Date | string = new Date()): T | null {
  return rows.find((row) => !isSlotUnavailable(row, now)) || upcomingSlots(rows, now)[0] || rows[0] || null;
}
