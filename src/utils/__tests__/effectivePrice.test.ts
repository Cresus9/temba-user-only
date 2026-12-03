import { describe, expect, it } from 'vitest';
import {
  normalizeEffectivePrice,
  normalizeEffectivePrices,
  priceFor,
  promoBadge,
  promoEndsLabel,
  promoView,
  withEffectivePrices,
} from '../effectivePrice';

const promoRow = {
  ticket_type_id: 'a',
  price: 3500,
  original_price: 5000,
  discount_percent: 30,
  tier_label: 'Prévente',
  ends_at: '2026-12-20T00:00:00Z',
  is_promo: true,
};

describe('normalizeEffectivePrice', () => {
  it('accepts a coherent promo', () => {
    const p = normalizeEffectivePrice(promoRow)!;
    expect(p.is_promo).toBe(true);
    expect(p.original_price).toBe(5000);
    expect(p.discount_percent).toBe(30);
  });
  it('drops promo fields when there is no promo', () => {
    const p = normalizeEffectivePrice({ ticket_type_id: 'a', price: '5000', is_promo: false, original_price: null })!;
    expect(p).toMatchObject({ price: 5000, is_promo: false, original_price: null, tier_label: null });
  });
  it('never shows a fake discount when original is not above price', () => {
    expect(normalizeEffectivePrice({ ...promoRow, original_price: 3500 })!.is_promo).toBe(false);
    expect(normalizeEffectivePrice({ ...promoRow, original_price: 2000 })!.is_promo).toBe(false);
    expect(normalizeEffectivePrice({ ...promoRow, discount_percent: 0 })!.is_promo).toBe(false);
  });
  it('rejects garbage', () => {
    expect(normalizeEffectivePrice(null)).toBeNull();
    expect(normalizeEffectivePrice({ price: 10 })).toBeNull();
    expect(normalizeEffectivePrice({ ticket_type_id: 'a', price: -1 })).toBeNull();
    expect(normalizeEffectivePrices('nope').size).toBe(0);
  });
  it('defaults the label to Prévente', () => {
    expect(normalizeEffectivePrice({ ...promoRow, tier_label: '  ' })!.tier_label).toBe('Prévente');
  });
});

describe('labels', () => {
  it('formats the badge with a no-break space', () => {
    expect(promoBadge(30)).toBe('-30\u00a0%');
    expect(promoBadge(29.9)).toBe('-29\u00a0%');
  });
  it('shows the last inclusive day in Ouagadougou time', () => {
    // ends_at is exclusive: midnight on the 20th means the 19th is the last day.
    expect(promoEndsLabel('2026-12-20T00:00:00Z')).toBe('jusqu’au 19 déc.');
    expect(promoEndsLabel('2026-12-20T23:59:00Z')).toBe('jusqu’au 20 déc.');
    expect(promoEndsLabel(null)).toBeNull();
    expect(promoEndsLabel('not a date')).toBeNull();
  });
  it('builds a promo view only for a live promo', () => {
    expect(promoView(normalizeEffectivePrice(promoRow))).toMatchObject({ original: 5000, badge: '-30\u00a0%', tierLabel: 'Prévente' });
    expect(promoView(normalizeEffectivePrice({ ticket_type_id: 'a', price: 10, is_promo: false }))).toBeNull();
    expect(promoView(null)).toBeNull();
  });
});

describe('priceFor / withEffectivePrices', () => {
  const map = normalizeEffectivePrices([promoRow]);
  it('falls back to the regular price without server data', () => {
    expect(priceFor('a', 5000, new Map())).toBe(5000);
    expect(priceFor('a', 5000, null)).toBe(5000);
    expect(priceFor('a', 5000, map)).toBe(3500);
  });
  it('returns the input untouched when the map is empty', () => {
    const list = [{ id: 'a', price: 5000 }];
    expect(withEffectivePrices(list, new Map())).toBe(list);
  });
  it('overlays only types with a promo', () => {
    const out = withEffectivePrices([{ id: 'a', price: 5000 }, { id: 'b', price: 1000 }], map);
    expect(out[0]).toMatchObject({ price: 3500, regular_price: 5000 });
    expect(out[0].promo?.badge).toBe('-30\u00a0%');
    expect(out[1]).toEqual({ id: 'b', price: 1000 });
  });
  it('is idempotent and keeps the real regular price', () => {
    const once = withEffectivePrices([{ id: 'a', price: 5000 }], map);
    const twice = withEffectivePrices(once, map);
    expect(twice[0]).toMatchObject({ price: 3500, regular_price: 5000 });
  });
  it('reverts a stale promo that ended', () => {
    const once = withEffectivePrices([{ id: 'a', price: 5000 }], map);
    const ended = normalizeEffectivePrices([{ ticket_type_id: 'a', price: 5000, is_promo: false }]);
    const out = withEffectivePrices(once, ended)[0];
    expect(out.price).toBe(5000);
    expect(out.promo).toBeUndefined();
    expect(out.regular_price).toBeUndefined();
  });
});
