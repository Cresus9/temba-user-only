/**
 * Build-time copy of netlify/edge-functions/lib/sitemapEvents.ts (the live
 * sitemap). Node cannot import that TypeScript file, so the rules are repeated
 * here; src/utils/__tests__/sitemapEvents.test.ts checks both give the same list.
 * Keep the two in sync.
 */

export const SITEMAP_PAST_EVENT_DAYS = 30;

function ymdOf(value) {
  const m = String(value ?? '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

export function shiftYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function eventLastDay(row) {
  const days = (row.event_dates ?? [])
    .filter((d) => ymdOf(d.date) && (!d.status || String(d.status).toLowerCase() === 'active'))
    .map((d) => ymdOf(d.date));
  const own = ymdOf(row.date);
  if (own) days.push(own);
  if (!days.length) return null;
  return days.sort()[days.length - 1];
}

export function isSitemapEvent(row, today, pastDays = SITEMAP_PAST_EVENT_DAYS) {
  if (row.is_permanent) return true;
  const last = eventLastDay(row);
  if (!last) return false;
  return last >= shiftYmd(today, -pastDays);
}

export function sitemapLastmod(row) {
  return ymdOf(row.updated_at) ?? ymdOf(row.created_at) ?? undefined;
}
