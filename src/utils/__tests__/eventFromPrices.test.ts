import { describe, expect, it } from 'vitest';
import {
  applyFromPriceToCard,
  eventFromPriceMap,
  fromPricePromoView,
  normalizeEventFromPrice,
  withFromPrefix,
  detailHeroPromo,
} from '../eventFromPrices';
import { eventPricePresentation } from '../labels';

const F = (n: string) => n + '\u00a0F\u00a0CFA';
const K = '\u202f';

// Live row for Festival Bobo Ambiance – 5e édition (event_from_prices, 24 Dec 2026).
const bobo = {
  event_id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
  from_price: 1000,
  from_original_price: 3000,
  from_discount_percent: 66,
  from_tier_label: 'Promo Special',
  promo_ends_at: '2026-12-25T09:18:00+00:00',
  has_promo: true,
};

const card = (event: Parameters<typeof eventPricePresentation>[0], row: unknown) =>
  withFromPrefix(applyFromPriceToCard(eventPricePresentation(event), normalizeEventFromPrice(row), 'XOF'));

describe('normalizeEventFromPrice', () => {
  it('accepts the live Bobo promo (1 000 instead of 3 000, -66 %)', () => {
    const row = normalizeEventFromPrice(bobo)!;
    expect(row).toMatchObject({ from_price: 1000, from_original_price: 3000, from_discount_percent: 66, has_promo: true });
    expect(fromPricePromoView(row)).toMatchObject({ original: 3000, percent: 66, badge: '-66\u00a0%', tierLabel: 'Promo Special' });
  });

  it('treats an ended promo (has_promo false) as a plain from-price', () => {
    const row = normalizeEventFromPrice({ ...bobo, has_promo: false })!;
    expect(row.has_promo).toBe(false);
    expect(row.from_original_price).toBeNull();
    expect(fromPricePromoView(row)).toBeNull();
  });

  it('never invents a discount from incoherent fields', () => {
    expect(normalizeEventFromPrice({ ...bobo, from_original_price: 1000 })!.has_promo).toBe(false);
    expect(normalizeEventFromPrice({ ...bobo, from_discount_percent: 0 })!.has_promo).toBe(false);
    expect(normalizeEventFromPrice({ ...bobo, from_discount_percent: 120 })!.has_promo).toBe(false);
  });

  it('drops rows without a real price (0 or missing), so nothing is labelled free', () => {
    expect(normalizeEventFromPrice({ ...bobo, from_price: 0 })).toBeNull();
    expect(normalizeEventFromPrice({ ...bobo, from_price: null })).toBeNull();
    expect(normalizeEventFromPrice(null)).toBeNull();
  });

  it('builds a map keyed by event id', () => {
    const map = eventFromPriceMap([bobo, { event_id: 'x', from_price: 0 }]);
    expect(map.size).toBe(1);
    expect(map.get(bobo.event_id)?.from_price).toBe(1000);
  });
});

describe('card price with the live from-price', () => {
  it('listing feed without ticket_types: shows the promo like mobile', () => {
    const price = card({ price: 3000, currency: 'XOF' }, bobo);
    expect(price.label).toBe('Dès ' + F('1' + K + '000'));
    expect(price.promo).toMatchObject({ original: 3000, badge: '-66\u00a0%' });
  });

  it('multi-tier event with ticket_types keeps "Dès" and uses the cheapest live price', () => {
    const price = card({
      price: 3000,
      currency: 'XOF',
      ticket_types: [
        { price: 3000, sales_enabled: true },
        { price: 5000, sales_enabled: true },
      ],
    }, bobo);
    expect(price.label).toBe('Dès ' + F('1' + K + '000'));
    expect(price.promo?.badge).toBe('-66\u00a0%');
  });

  it('expired promo: regular price, no strikethrough, no badge', () => {
    const price = card({ price: 3000, currency: 'XOF' }, { ...bobo, from_price: 3000, has_promo: false });
    expect(price.label).toBe(F('3' + K + '000'));
    expect(price.promo).toBeUndefined();
  });

  it('no from-price row: unchanged', () => {
    const base = eventPricePresentation({ price: 3000, currency: 'XOF' });
    expect(card({ price: 3000, currency: 'XOF' }, undefined)).toEqual(base);
  });

  it('no promo and a different live from-price: follows the live price', () => {
    const price = card({ price: 3000, currency: 'XOF' }, { event_id: 'e', from_price: 2500, has_promo: false });
    expect(price.label).toBe(F('2' + K + '500'));
    expect(price.promo).toBeUndefined();
  });

  it('sales not open: keeps "vente pas encore ouverte" and shows no promo', () => {
    const event = { price: 3000, currency: 'XOF', ticket_types: [{ price: 3000, sales_enabled: false }] };
    const price = card(event, bobo);
    expect(price).toEqual(eventPricePresentation(event));
    expect(price.promo).toBeUndefined();
  });

  it('price 0 / unset: stays "Prix bientôt disponible", never "Gratuit"', () => {
    for (const price of [0, null, undefined]) {
      const out = card({ price, currency: 'XOF' }, { ...bobo, from_price: 1000 });
      expect(out.label).toBe('Prix bientôt disponible');
      expect(out.label).not.toMatch(/gratuit/i);
      expect(out.promo).toBeUndefined();
    }
  });
});

describe('event page hero promo', () => {
  const map = eventFromPriceMap([bobo]);
  const event = { id: bobo.event_id, price: 3000, currency: 'XOF' };

  it('shows "Dès 1 000 F CFA" with -66 % while on sale', () => {
    const hit = detailHeroPromo(event, 'open', map)!;
    expect(hit.label).toBe('Dès ' + F('1' + K + '000'));
    expect(hit.promo.badge).toBe('-66\u00a0%');
  });

  it('shows nothing when sales are not open, ended, or no promo', () => {
    expect(detailHeroPromo(event, 'soon', map)).toBeNull();
    expect(detailHeroPromo(event, 'ended', map)).toBeNull();
    expect(detailHeroPromo(event, 'open', eventFromPriceMap([{ ...bobo, has_promo: false }]))).toBeNull();
    expect(detailHeroPromo({ ...event, id: 'other' }, 'open', map)).toBeNull();
  });
});
