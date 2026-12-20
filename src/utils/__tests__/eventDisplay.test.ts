import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import { isActiveEventDate, isLiveSpan, isPastSpan, spanFor } from '../eventDisplay';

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
  it('keeps a single-day event eligible on its event day and drops it the day after', () => {
    const row = event({ id: 'one', date: '2026-12-20' });
    const span = spanFor(row);
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, '2026-12-20')).toBe(false);
    expect(isLiveSpan(span, '2026-12-20')).toBe(false);
    expect(isPastSpan(span, '2026-12-21')).toBe(true);
  });

  it('keeps a multi-day event eligible on its final day (Dec 19–20 viewed on Dec 20)', () => {
    const row = event({ id: 'zone1', date: '2026-12-19', title: 'Festival de la Zone 1 – 5e édition' });
    const span = spanFor(row, { dates: ['2026-12-19', '2026-12-20'], min: '', max: '' });
    expect(span.min).toBe('2026-12-19');
    expect(span.max).toBe('2026-12-20');
    expect(isPastSpan(span, '2026-12-19')).toBe(false);
    expect(isPastSpan(span, '2026-12-20')).toBe(false);
    expect(isLiveSpan(span, '2026-12-20')).toBe(true);
    expect(isPastSpan(span, '2026-12-21')).toBe(true);
  });

  it('does not treat a YYYY-MM-DD end date as the previous local day', () => {
    const span = { dates: ['2026-12-20'], min: '2026-12-20', max: '2026-12-20' };
    expect(isPastSpan(span, '2026-12-20')).toBe(false);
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
