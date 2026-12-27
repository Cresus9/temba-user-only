import { formatCalendarDate } from '../utils/formatters';

/** English counterpart of frDayRange: "December 26, 2026", "December 19 – 20, 2026", "December 30, 2026 – January 2, 2027". */
export function displayDayRange(first?: string | null, last?: string | null): string {
  const a = String(first ?? '').split('T')[0];
  const b = String(last ?? '').split('T')[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a)) return '';
  const full = (iso: string) => formatCalendarDate(iso, { month: 'long', day: 'numeric', year: 'numeric' }, 'UTC', 'en-US');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b) || a === b) return full(a);
  if (a.slice(0, 7) === b.slice(0, 7)) {
    return `${formatCalendarDate(a, { month: 'long', day: 'numeric' }, 'UTC', 'en-US')} – ${Number(b.slice(8, 10))}, ${b.slice(0, 4)}`;
  }
  return `${full(a)} – ${full(b)}`;
}
