import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import {
  isActiveEventDate,
  isLiveSpan,
  isPastSpan,
  listingClosesAt,
  ouagaInstant,
  spanFor,
  spanFromDateRows,
} from '../eventDisplay';

function event(partial: Partial<Event> & { id: string }): Event {
  return {
    title: partial.title ?? partial.id,
    description: '',
    date: partial.date ?? '2026-12-20',
    time: '20:00',
    location: 'Ouagadougou',
    image_url: '',
    price: 5000,
    currency: 'XOF',
    capacity: 0,
    tickets_sold: 0,
    status: 'PUBLISHED',
    featured: true,
    city: 'Ouagadougou',
    ...partial,
  } as Event;
}

describe('spanFor / isPastSpan', () => {
  it('keeps a single-day event eligible on its event day and drops it after the 12h grace window', () => {
    const row = event({ id: 'one', date: '2026-12-20' });
    const span = spanFor(row);
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, ouagaInstant('2026-12-20', 23, 59))).toBe(false);
    expect(isLiveSpan(span, '2026-12-20')).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 0, 5))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 11, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 12, 0))).toBe(true);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 12, 1))).toBe(true);
  });

  it('keeps a multi-day event eligible on its final day (Dec 19–20 viewed on Dec 20)', () => {
    const row = event({ id: 'zone1', date: '2026-12-19', title: 'Festival de la Zone 1 – 5e édition' });
    const span = spanFor(row, { dates: ['2026-12-19', '2026-12-20'], min: '', max: '' });
    expect(span.min).toBe('2026-12-19');
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, ouagaInstant('2026-12-19', 18, 0))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-20', 23, 59))).toBe(false);
    expect(isLiveSpan(span, '2026-12-20')).toBe(true);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 0, 5))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 11, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 12, 1))).toBe(true);
  });

  it('uses the latest event_dates day when events.date is earlier', () => {
    const row = event({ id: 'fest', date: '2026-12-18' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-18', start_time: '18:00', end_time: null, status: 'ACTIVE' },
      { date: '2026-12-20', start_time: '18:00', end_time: null, status: 'ACTIVE' },
    ]);
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 11, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 12, 1))).toBe(true);
  });

  it('measures 12h from an explicit same-day end_time (23:00 → 11:00 next day)', () => {
    const row = event({ id: 'late', date: '2026-12-20', time: '20:00' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-20', start_time: '20:00', end_time: '23:00', status: 'ACTIVE' },
    ]);
    expect(listingClosesAt(span.max, span.startTime, span.endTime)?.toISOString()).toBe('2026-12-21T11:00:00.000Z');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 11, 0))).toBe(true);
  });

  it('treats an overnight end_time as the next calendar morning (02:00 → 14:00)', () => {
    const row = event({ id: 'night', date: '2026-12-20', time: '22:00' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-20', start_time: '22:00', end_time: '02:00', status: 'ACTIVE' },
    ]);
    expect(listingClosesAt(span.max, span.startTime, span.endTime)?.toISOString()).toBe('2026-12-21T14:00:00.000Z');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 13, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 14, 0))).toBe(true);
  });

  it('does not treat a YYYY-MM-DD end date as the previous local day', () => {
    const span = { dates: ['2026-12-20'], min: '2026-12-20', max: '2026-12-20' };
    expect(isPastSpan(span, ouagaInstant('2026-12-20', 12, 0))).toBe(false);
  });
});

describe('isActiveEventDate', () => {
  it('keeps ACTIVE rows and drops cancelled ones', () => {
    expect(isActiveEventDate('ACTIVE')).toBe(true);
    expect(isActiveEventDate('active')).toBe(true);
    expect(isActiveEventDate(null)).toBe(true);
    expect(isActiveEventDate('CANCELLED')).toBe(false);
  });
});
