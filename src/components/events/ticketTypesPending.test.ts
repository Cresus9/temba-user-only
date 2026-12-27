import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import { heroPriceLine, isDateUnavailable, ticketMode, ticketTypesPending, type PanelDate } from './EventTicketPanel';
import { ouagaInstant } from '../../utils/eventDisplay';

function event(partial: Partial<Event> = {}): Event {
  return {
    id: 'e1',
    title: 'Concert test',
    description: '',
    date: '2026-12-26',
    time: '20:00',
    location: 'Ouagadougou',
    image_url: '',
    price: 0,
    currency: 'XOF',
    capacity: 100,
    tickets_sold: 0,
    status: 'PUBLISHED',
    featured: false,
    ...partial,
  };
}

describe('ticketTypesPending', () => {
  it('treats a missing ticket_types field as still loading', () => {
    expect(ticketTypesPending(event())).toBe(true);
    expect(ticketTypesPending(event({ ticket_types: undefined }))).toBe(true);
  });

  it('treats an empty loaded list as published with no tiers', () => {
    expect(ticketTypesPending(event({ ticket_types: [] }))).toBe(false);
  });
});

describe('heroPriceLine while tickets load', () => {
  it('does not announce a missing price before ticket_types arrive', () => {
    expect(heroPriceLine(event(), 'none')).toBe('');
  });

  it('keeps the unpublished-price copy once ticket_types loaded empty', () => {
    expect(heroPriceLine(event({ ticket_types: [] }), 'none')).toBe('Prix bientôt disponible');
  });
});

describe('ticketMode after ticket_types load', () => {
  it('returns none when the organizer published no tiers', () => {
    expect(ticketMode(event({ ticket_types: [] }), [])).toBe('none');
  });

  it('returns soon when priced tiers exist but sales are closed', () => {
    expect(ticketMode(event({
      ticket_types: [{
        id: 't1',
        event_id: 'e1',
        name: 'Standard',
        description: '',
        price: 5000,
        quantity: 100,
        available: 100,
        max_per_order: 10,
        sales_enabled: false,
      }],
    }), [])).toBe('soon');
  });
});

const onSale = {
  id: 't1',
  event_id: 'e1',
  name: 'Standard',
  description: '',
  price: 5000,
  quantity: 100,
  available: 100,
  max_per_order: 10,
  sales_enabled: true,
};

function panelDate(partial: Partial<PanelDate> & { date: string }): PanelDate {
  return {
    id: partial.id ?? partial.date,
    start_time: partial.start_time ?? '20:00',
    end_time: partial.end_time ?? null,
    ...partial,
  };
}

describe('ticketMode 04:00 next-morning cutoff', () => {
  const selling = event({ date: '2026-12-20', time: '20:00', ticket_types: [onSale] as Event['ticket_types'] });

  it('stays purchasable at 23:59 on the final day and through 03:59 the next morning', () => {
    const dates = [panelDate({ date: '2026-12-20' })];
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-20', 23, 59))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 0, 5))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 3, 59))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 4, 0))).toBe('ended');
  });

  it('shows Événement terminé at 04:00 the next morning when there is no end_time', () => {
    expect(ticketMode(selling, [panelDate({ date: '2026-12-20' })], ouagaInstant('2026-12-21', 4, 1))).toBe('ended');
  });

  it('closes at 04:00 next morning regardless of a same-day end_time of 23:00', () => {
    const dates = [panelDate({ date: '2026-12-20', start_time: '20:00', end_time: '23:00' })];
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 3, 59))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 4, 0))).toBe('ended');
  });

  it('keeps a 16:00–02:00 overnight day bookable until 03:59 and closes it at 04:00', () => {
    const dates = [panelDate({ date: '2026-12-20', start_time: '22:00', end_time: '02:00' })];
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 2, 30))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 3, 59))).toBe('open');
    expect(ticketMode(selling, dates, ouagaInstant('2026-12-21', 4, 0))).toBe('ended');
  });

  it('uses the final event_dates day when events.date is earlier', () => {
    const multi = event({ date: '2026-12-18', time: '18:00', ticket_types: [onSale] as Event['ticket_types'] });
    const dates = [
      panelDate({ id: 'd1', date: '2026-12-18' }),
      panelDate({ id: 'd2', date: '2026-12-20' }),
    ];
    expect(ticketMode(multi, dates, ouagaInstant('2026-12-21', 3, 59))).toBe('open');
    expect(ticketMode(multi, dates, ouagaInstant('2026-12-21', 4, 0))).toBe('ended');
  });
});

describe('isDateUnavailable 04:00 next-morning cutoff', () => {
  it('does not mark yesterday Passé before 04:00 when there is no end_time', () => {
    const row = panelDate({ date: '2026-12-20' });
    expect(isDateUnavailable(row, ouagaInstant('2026-12-21', 0, 5))).toBe(false);
    expect(isDateUnavailable(row, ouagaInstant('2026-12-21', 3, 59))).toBe(false);
    expect(isDateUnavailable(row, ouagaInstant('2026-12-21', 4, 0))).toBe(true);
  });

  it('keeps the final multi-day date selectable while earlier days are already past', () => {
    const first = panelDate({ id: 'd1', date: '2026-12-19' });
    const last = panelDate({ id: 'd2', date: '2026-12-20' });
    const now = ouagaInstant('2026-12-21', 0, 5);
    expect(isDateUnavailable(first, now)).toBe(true);
    expect(isDateUnavailable(last, now)).toBe(false);
  });
});


describe('ticketMode timezone and COMPLETED', () => {
  const selling = event({ date: '2026-12-26', time: '16:00', ticket_types: [onSale] as Event['ticket_types'] });
  const dates = [panelDate({ date: '2026-12-26', start_time: '16:00', end_time: '02:00' })];

  it('uses America/New_York local time (winter UTC-5, summer UTC-4)', () => {
    const ny = { ...selling, timezone: 'America/New_York' };
    expect(ticketMode(ny, dates, new Date('2026-12-27T08:59:00Z'))).toBe('open');
    expect(ticketMode(ny, dates, new Date('2026-12-27T09:00:00Z'))).toBe('ended');
    const summer = { ...ny, date: '2026-07-10' };
    expect(ticketMode(summer, [panelDate({ date: '2026-07-10' })], new Date('2026-07-11T07:59:00Z'))).toBe('open');
    expect(ticketMode(summer, [panelDate({ date: '2026-07-10' })], new Date('2026-07-11T08:00:00Z'))).toBe('ended');
  });

  it('ends sales for an event already moved to past (COMPLETED)', () => {
    expect(ticketMode({ ...selling, status: 'COMPLETED' }, dates, ouagaInstant('2026-12-26', 20, 0))).toBe('ended');
  });
});
