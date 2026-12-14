import { describe, expect, it } from 'vitest';
import * as live from '../../../netlify/edge-functions/lib/sitemapEvents';
// @ts-expect-error plain .mjs build script helper, no type declarations
import * as build from '../../../scripts/lib/sitemapEvents.mjs';

const today = '2026-12-13';
const rows = [
  { id: 'upcoming', date: '2026-12-19', updated_at: '2026-12-10T09:00:00+00:00', created_at: '2026-11-01T00:00:00+00:00', event_dates: [{ date: '2026-12-19', status: 'ACTIVE' }, { date: '2026-12-20', status: 'ACTIVE' }] },
  { id: 'today', date: '2026-12-13', updated_at: null, created_at: '2026-12-01T12:00:00+00:00' },
  { id: 'recent-past', date: '2026-11-20', updated_at: '2026-11-21T00:00:00+00:00' },
  { id: 'edge-30d', date: '2026-11-13', updated_at: '2026-11-14T00:00:00+00:00' },
  { id: 'old-past', date: '2026-11-12', updated_at: '2026-09-18T00:00:00+00:00' },
  { id: 'old-multi-day-still-recent', date: '2026-09-01', event_dates: [{ date: '2026-09-01' }, { date: '2026-12-01', status: 'ACTIVE' }] },
  { id: 'cancelled-day-ignored', date: '2026-08-01', event_dates: [{ date: '2026-12-30', status: 'CANCELLED' }] },
  { id: 'permanent', date: '2026-01-01', is_permanent: true, updated_at: '2026-12-02T00:00:00+00:00' },
  { id: 'undated' },
];

describe('sitemap event rules', () => {
  it('keeps upcoming, permanent and recently ended events, and drops events over 30 days past', () => {
    const kept = rows.filter((r) => live.isSitemapEvent(r, today)).map((r) => r.id);
    expect(kept).toEqual(['upcoming', 'today', 'recent-past', 'edge-30d', 'old-multi-day-still-recent', 'permanent']);
  });

  it('uses updated_at for lastmod, then created_at, and never invents a date', () => {
    expect(live.sitemapLastmod(rows[0])).toBe('2026-12-10');
    expect(live.sitemapLastmod(rows[1])).toBe('2026-12-01');
    expect(live.sitemapLastmod(rows[8])).toBeUndefined();
  });

  it('shifts calendar days without local-time parsing', () => {
    expect(live.shiftYmd('2026-12-13', -30)).toBe('2026-11-13');
    expect(live.shiftYmd('2027-01-05', -10)).toBe('2026-12-26');
  });

  it('the build-time script gives the same list and lastmods as the live sitemap', () => {
    for (const r of rows) {
      expect(build.isSitemapEvent(r, today)).toBe(live.isSitemapEvent(r, today));
      expect(build.sitemapLastmod(r)).toBe(live.sitemapLastmod(r));
    }
  });
});
