import { describe, expect, it } from 'vitest';
import { formatCheckoutPrice, formatCurrency, formatXofAmount } from '../formatters';
import { buyerPayableTotal } from '../checkoutTotals';
import { eventPricePresentation, ticketNameFr, tierLabel } from '../labels';

describe('formatCurrency / formatXofAmount', () => {
  it('prints XOF as "1 000 F CFA" and never as "FCFA" without F', () => {
    expect(formatCurrency(1000, 'XOF')).toBe('1\u202f000\u00a0F\u00a0CFA');
    expect(formatXofAmount(1000)).toBe('1\u202f000\u00a0F\u00a0CFA');
    expect(formatCheckoutPrice(1000, 'XOF')).toBe(formatCurrency(1000, 'XOF'));
    expect(formatCurrency(0, 'XOF')).toBe('0\u00a0F\u00a0CFA');
    expect(formatCurrency(1000, 'XOF')).not.toContain('FCFA');
    expect(formatCurrency(1000, 'XOF')).not.toMatch(/Gratuit/i);
    expect(formatCurrency(0, 'XOF')).not.toMatch(/Gratuit/i);
  });
});

describe('buyerPayableTotal', () => {
  it('equals ticket subtotal plus add-ons, with no buyer fee', () => {
    expect(buyerPayableTotal(2000)).toBe(2000);
    expect(buyerPayableTotal(2000, 500)).toBe(2500);
    expect(buyerPayableTotal(2000)).not.toBe(2040);
    expect(buyerPayableTotal(0, 0)).toBe(0);
  });
});

describe('eventPricePresentation', () => {
  it('never says Gratuit for a zero or missing price, or is_free', () => {
    const zero = eventPricePresentation({ price: 0, currency: 'XOF', ticket_types: [] });
    expect(zero.label).toBe('Prix bientôt disponible');
    expect(zero.label).not.toMatch(/Gratuit/i);

    const none = eventPricePresentation({ price: null, currency: 'XOF' });
    expect(none.label).toBe('Prix bientôt disponible');

    const flagged = eventPricePresentation({ price: 0, currency: 'XOF', is_free: true });
    expect(flagged.label).not.toMatch(/Gratuit/i);

    const soon = eventPricePresentation({
      currency: 'XOF',
      ticket_types: [{ price: 2500, sales_enabled: false }],
    });
    expect(soon.label).toContain('vente pas encore ouverte');
    expect(soon.label).toContain('F');
    expect(soon.label).toContain('CFA');
    expect(soon.label).not.toContain('FCFA');
  });

  it('shows a paid open type as 1 000 F CFA (or Dès when several)', () => {
    const one = eventPricePresentation({
      currency: 'XOF',
      ticket_types: [{ price: 1000, sales_enabled: true, available: 10 }],
    });
    expect(one.tone).toBe('paid');
    expect(one.label).toBe('1\u202f000\u00a0F\u00a0CFA');

    const range = eventPricePresentation({
      currency: 'XOF',
      ticket_types: [
        { price: 1500, sales_enabled: true, available: 10 },
        { price: 3000, sales_enabled: true, available: 10 },
      ],
    });
    expect(range.label.startsWith('Dès ')).toBe(true);
  });
});

describe('copy helpers', () => {
  it('does not map English free ticket names to Gratuit', () => {
    expect(ticketNameFr('free')).not.toMatch(/Gratuit/i);
    expect(tierLabel('free')).toBe('Invitation');
  });
});

describe('eventPricePresentation promo', () => {
  it('carries the promo of the cheapest open ticket', () => {
    const promo = { original: 5000, percent: 30, badge: '-30\u00a0%', tierLabel: 'Prévente', endsAt: null, endsLabel: null };
    const out = eventPricePresentation({
      price: 3500,
      currency: 'XOF',
      ticket_types: [{ price: 3500, sales_enabled: true, promo }, { price: 8000, sales_enabled: true }],
    });
    expect(out.promo).toEqual(promo);
    expect(out.label).toMatch(/^Dès /);
  });
  it('has no promo by default', () => {
    expect(eventPricePresentation({ price: 5000, currency: 'XOF', ticket_types: [{ price: 5000, sales_enabled: true }] }).promo).toBeUndefined();
  });
});
