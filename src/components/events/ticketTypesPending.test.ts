import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import { heroPriceLine, ticketMode, ticketTypesPending } from './EventTicketPanel';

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
