import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import {
  eventDayClosesAt,
  eventPastAt,
  isActiveEventDate,
  isEventDayBookable,
  isScheduleEventDate,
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
  it('keeps a single-day event listed on its event day and moves it to past at 10:00 the next morning', () => {
    const row = event({ id: 'one', date: '2026-12-20' });
    const span = spanFor(row);
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, ouagaInstant('2026-12-20', 23, 59))).toBe(false);
    expect(isLiveSpan(span, '2026-12-20')).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 0, 5))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 9, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 0))).toBe(true);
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
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 9, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 0))).toBe(true);
  });

  it('uses the latest event_dates day when events.date is earlier', () => {
    const row = event({ id: 'fest', date: '2026-12-18' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-18', start_time: '18:00', end_time: null, status: 'ACTIVE' },
      { date: '2026-12-20', start_time: '18:00', end_time: null, status: 'ACTIVE' },
    ]);
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 9, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 0))).toBe(true);
  });

  it('ignores end_time: a 23:00 end still moves to past at 10:00 next morning', () => {
    const row = event({ id: 'late', date: '2026-12-20', time: '20:00' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-20', start_time: '20:00', end_time: '23:00', status: 'ACTIVE' },
    ]);
    expect(listingClosesAt(span.max, span.startTime, span.endTime)?.toISOString()).toBe('2026-12-21T11:00:00.000Z');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 9, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 0))).toBe(true);
  });

  it('moves an overnight event (16:00–02:00) to past at 10:00 the morning after its day', () => {
    const row = event({ id: 'night', date: '2026-12-20', time: '22:00' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-20', start_time: '22:00', end_time: '02:00', status: 'ACTIVE' },
    ]);
    expect(listingClosesAt(span.max, span.startTime, span.endTime)?.toISOString()).toBe('2026-12-21T14:00:00.000Z');
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 9, 59))).toBe(false);
    expect(isPastSpan(span, ouagaInstant('2026-12-21', 10, 0))).toBe(true);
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

describe('event day 04:00 cutoff and event 10:00 past cutoff', () => {
  it('keeps a 16:00–02:00 day on Dec 26 bookable until Dec 27 03:59:59 and closes it at 04:00', () => {
    expect(eventDayClosesAt('2026-12-26')?.toISOString()).toBe('2026-12-27T04:00:00.000Z');
    expect(isEventDayBookable('2026-12-26', new Date('2026-12-27T03:59:59Z'))).toBe(true);
    expect(isEventDayBookable('2026-12-26', new Date('2026-12-27T04:00:00Z'))).toBe(false);
    expect(isEventDayBookable('2026-12-26', ouagaInstant('2026-12-26', 23, 0))).toBe(true);
  });

  it('uses the event timezone: America/New_York in winter (UTC-5) and summer (UTC-4)', () => {
    expect(eventDayClosesAt('2026-12-26', 'America/New_York')?.toISOString()).toBe('2026-12-27T09:00:00.000Z');
    expect(isEventDayBookable('2026-12-26', new Date('2026-12-27T08:59:00Z'), 'America/New_York')).toBe(true);
    expect(isEventDayBookable('2026-12-26', new Date('2026-12-27T09:00:00Z'), 'America/New_York')).toBe(false);
    expect(eventDayClosesAt('2026-07-10', 'America/New_York')?.toISOString()).toBe('2026-07-11T08:00:00.000Z');
    expect(isEventDayBookable('2026-07-10', new Date('2026-07-11T07:59:00Z'), 'America/New_York')).toBe(true);
    expect(isEventDayBookable('2026-07-10', new Date('2026-07-11T08:00:00Z'), 'America/New_York')).toBe(false);
  });

  it('defaults missing or unknown timezones to Africa/Ouagadougou', () => {
    expect(eventDayClosesAt('2026-12-26', null)?.toISOString()).toBe('2026-12-27T04:00:00.000Z');
    expect(eventDayClosesAt('2026-12-26', 'Not/AZone')?.toISOString()).toBe('2026-12-27T04:00:00.000Z');
  });

  it('moves the event to past at 10:00 local the day after its final day (09:59 vs 10:00)', () => {
    const ouaga = spanFor(event({ id: 'o', date: '2026-12-26' }));
    expect(eventPastAt('2026-12-26')?.toISOString()).toBe('2026-12-27T10:00:00.000Z');
    expect(isPastSpan(ouaga, ouagaInstant('2026-12-27', 9, 59))).toBe(false);
    expect(isPastSpan(ouaga, ouagaInstant('2026-12-27', 10, 0))).toBe(true);

    const ny = spanFor(event({ id: 'ny', date: '2026-12-26', timezone: 'America/New_York' }));
    expect(eventPastAt('2026-12-26', 'America/New_York')?.toISOString()).toBe('2026-12-27T15:00:00.000Z');
    expect(isPastSpan(ny, new Date('2026-12-27T14:59:00Z'))).toBe(false);
    expect(isPastSpan(ny, new Date('2026-12-27T15:00:00Z'))).toBe(true);

    const nySummer = spanFor(event({ id: 'nys', date: '2026-07-10', timezone: 'America/New_York' }));
    expect(eventPastAt('2026-07-10', 'America/New_York')?.toISOString()).toBe('2026-07-11T14:00:00.000Z');
    expect(isPastSpan(nySummer, new Date('2026-07-11T13:59:00Z'))).toBe(false);
    expect(isPastSpan(nySummer, new Date('2026-07-11T14:00:00Z'))).toBe(true);
  });

  it('keeps COMPLETED days in the span so a multi-day event keeps its final day', () => {
    const row = event({ id: 'bobo', date: '2026-12-26' });
    const span = spanFromDateRows(row, [
      { date: '2026-12-26', start_time: '16:00', end_time: '02:00', status: 'COMPLETED' },
      { date: '2026-12-27', start_time: '16:00', end_time: null, status: 'ACTIVE' },
    ]);
    expect(span.max).toBe('2026-12-27');
    expect(isScheduleEventDate('COMPLETED')).toBe(true);
    expect(isScheduleEventDate('CANCELLED')).toBe(false);
    const allClosed = spanFromDateRows(row, [
      { date: '2026-12-26', status: 'COMPLETED' },
      { date: '2026-12-27', status: 'COMPLETED' },
    ]);
    expect(allClosed.max).toBe('2026-12-27');
    expect(isPastSpan(allClosed, ouagaInstant('2026-12-28', 9, 59))).toBe(false);
    expect(isPastSpan(allClosed, ouagaInstant('2026-12-28', 10, 0))).toBe(true);
  });
});
