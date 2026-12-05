import { describe, expect, it } from 'vitest';
import type { TicketType } from '../../types/event';
import { preselectedTicketQty } from './EventTicketPanel';

function ticket(partial: Partial<TicketType> & { id: string; price: number }): TicketType {
  return {
    event_id: 'e1',
    name: partial.name || partial.id,
    description: '',
    quantity: 100,
    available: 100,
    max_per_order: 10,
    sales_enabled: true,
    ...partial,
  };
}

describe('preselectedTicketQty', () => {
  it('picks quantity 1 of the first cheapest on-sale tier', () => {
    const types = [
      ticket({ id: 'vip', name: 'VIP', price: 3000 }),
      ticket({ id: 'standard', name: 'Entrée standard', price: 1000 }),
      ticket({ id: 'gold', name: 'Gold', price: 2000 }),
    ];
    expect(preselectedTicketQty(types, 'open')).toEqual({ standard: 1 });
  });

  it('on a price tie, keeps the first in list order', () => {
    const types = [
      ticket({ id: 'early', price: 1000 }),
      ticket({ id: 'door', price: 1000 }),
    ];
    expect(preselectedTicketQty(types, 'open')).toEqual({ early: 1 });
  });

  it('skips sold-out, inactive and price-0 tiers', () => {
    const types = [
      ticket({ id: 'free', price: 0 }),
      ticket({ id: 'sold', price: 1000, available: 0 }),
      ticket({ id: 'off', price: 1000, sales_enabled: false }),
      ticket({ id: 'paused', price: 1000, is_paused: true }),
      ticket({ id: 'inactive', price: 1000, is_active: false }),
      ticket({ id: 'ok', price: 2000 }),
    ];
    expect(preselectedTicketQty(types, 'open')).toEqual({ ok: 1 });
  });

  it('selects nothing when sales are off, or when nothing is on sale', () => {
    const types = [ticket({ id: 'standard', price: 1000 })];
    expect(preselectedTicketQty(types, 'soon')).toEqual({});
    expect(preselectedTicketQty(types, 'none')).toEqual({});
    expect(preselectedTicketQty(types, 'sold')).toEqual({});
    expect(preselectedTicketQty(types, 'ended')).toEqual({});
    expect(preselectedTicketQty([ticket({ id: 'sold', price: 1000, available: 0 })], 'open')).toEqual({});
  });
});
