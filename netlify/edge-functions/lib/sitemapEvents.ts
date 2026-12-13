/**
 * Which events belong in sitemap.xml, and their lastmod. Plain TypeScript: no
 * Deno, Node or DOM APIs. Calendar days are handled as "YYYY-MM-DD" strings,
 * never with new Date('YYYY-MM-DD').
 *
 * Kept: upcoming events, permanent attractions, and events that ended in the
 * last SITEMAP_PAST_EVENT_DAYS days. Older past events stay reachable (the page
 * still exists) but leave the sitemap, so Google spends its crawl on live pages.
 *
 * scripts/generate-sitemap.mjs (build-time fallback file) repeats these rules;
 * src/utils/__tests__/sitemapEvents.test.ts checks that both give the same list.
 */

export const SITEMAP_PAST_EVENT_DAYS = 30;

export type SitemapEventRow = {
  id?: string | null;
  slug?: string | null;
  date?: string | null;
  is_permanent?: boolean | null;
  updated_at?: string | null;
  created_at?: string | null;
  event_dates?: { date?: string | null; status?: string | null }[] | null;
};

function ymdOf(value?: string | null): string | null {
  const m = String(value ?? "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/** "YYYY-MM-DD" shifted by whole days (UTC calendar arithmetic, no local time). */
export function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Last day the event runs: latest active event_dates row, else events.date. */
export function eventLastDay(row: SitemapEventRow): string | null {
  const days = (row.event_dates ?? [])
    .filter((d) => ymdOf(d.date) && (!d.status || String(d.status).toLowerCase() === "active"))
    .map((d) => ymdOf(d.date) as string);
  const own = ymdOf(row.date);
  if (own) days.push(own);
  if (!days.length) return null;
  return days.sort()[days.length - 1];
}

/** `today` is the Ouagadougou calendar day ("YYYY-MM-DD"). */
export function isSitemapEvent(row: SitemapEventRow, today: string, pastDays = SITEMAP_PAST_EVENT_DAYS): boolean {
  if (row.is_permanent) return true;
  const last = eventLastDay(row);
  if (!last) return false;
  return last >= shiftYmd(today, -pastDays);
}

/** lastmod from updated_at, else created_at. Undefined when neither exists: no invented date. */
export function sitemapLastmod(row: SitemapEventRow): string | undefined {
  return ymdOf(row.updated_at) ?? ymdOf(row.created_at) ?? undefined;
}
