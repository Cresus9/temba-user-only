import { describe, it, expect } from 'vitest';
import {
  isZeroDecimalCurrency,
  mobileMoneyAvailableForCurrency,
  normalizeCurrencyCode,
  roundMoneyForCurrency,
  roundPricePreservingCents,
  stripeSimpleModeAmount,
} from '../currencyAmount';
import { formatCheckoutPrice } from '../formatters';
import { normalizeEffectivePrice } from '../effectivePrice';
import { normalizeEventFromPrice } from '../eventFromPrices';

describe('currency rounding', () => {
  it('keeps whole-unit rounding for XOF and other zero-decimal currencies', () => {
    expect(roundMoneyForCurrency(2000.4, 'XOF')).toBe(2000);
    expect(roundMoneyForCurrency(2000.6, 'XOF')).toBe(2001);
    expect(roundMoneyForCurrency(1500, undefined)).toBe(1500);
    expect(roundMoneyForCurrency(1500.5, 'XAF')).toBe(1501);
    expect(isZeroDecimalCurrency('XOF')).toBe(true);
  });

  it('keeps cents for USD / EUR / GHS / NGN', () => {
    expect(roundMoneyForCurrency(19.99, 'USD')).toBe(19.99);
    expect(roundMoneyForCurrency(200, 'USD')).toBe(200);
    expect(roundMoneyForCurrency(10.005 + 9.985, 'USD')).toBe(19.99);
    expect(roundMoneyForCurrency(12.345, 'EUR')).toBe(12.35);
    expect(roundMoneyForCurrency(5.555, 'GHS')).toBe(5.56);
    expect(roundMoneyForCurrency(7.1, 'NGN')).toBe(7.1);
  });

  it('price maps keep whole XOF prices and preserve USD cents', () => {
    expect(roundPricePreservingCents(2500)).toBe(2500);
    expect(roundPricePreservingCents(19.99)).toBe(19.99);
    expect(normalizeEffectivePrice({ ticket_type_id: 'a', price: '5000', is_promo: false })!.price).toBe(5000);
    expect(normalizeEffectivePrice({ ticket_type_id: 'a', price: '19.99', is_promo: false })!.price).toBe(19.99);
    expect(normalizeEventFromPrice({ event_id: 'e', from_price: 2500 })!.from_price).toBe(2500);
    expect(normalizeEventFromPrice({ event_id: 'e', from_price: '19.99' })!.from_price).toBe(19.99);
  });
});

describe('create-stripe-payment simple mode payload', () => {
  it('XOF payload is unchanged: whole FCFA, currency XOF, amount_is_minor true', () => {
    expect(stripeSimpleModeAmount(2000, 'XOF')).toEqual({ amount: 2000, currency: 'XOF', amount_is_minor: true });
    expect(stripeSimpleModeAmount(2000, '')).toEqual({ amount: 2000, currency: 'XOF', amount_is_minor: true });
    expect(stripeSimpleModeAmount(2000, undefined)).toEqual({ amount: 2000, currency: 'XOF', amount_is_minor: true });
  });

  it('USD payload sends the real currency and cents ($19.99 -> 1999, $200.00 -> 20000)', () => {
    expect(stripeSimpleModeAmount(19.99, 'USD')).toEqual({ amount: 1999, currency: 'USD', amount_is_minor: true });
    expect(stripeSimpleModeAmount(200, 'usd')).toEqual({ amount: 20000, currency: 'USD', amount_is_minor: true });
    expect(stripeSimpleModeAmount(0.1 + 0.2, 'USD')).toEqual({ amount: 30, currency: 'USD', amount_is_minor: true });
  });
});

describe('Mobile Money availability', () => {
  it('is offered for XOF and unset currency only', () => {
    expect(mobileMoneyAvailableForCurrency('XOF')).toBe(true);
    expect(mobileMoneyAvailableForCurrency(undefined)).toBe(true);
    expect(mobileMoneyAvailableForCurrency('')).toBe(true);
    expect(mobileMoneyAvailableForCurrency('FCFA')).toBe(true);
    expect(mobileMoneyAvailableForCurrency('USD')).toBe(false);
    expect(mobileMoneyAvailableForCurrency('EUR')).toBe(false);
    expect(normalizeCurrencyCode('usd')).toBe('USD');
  });
});

describe('checkout price display', () => {
  it('shows USD as $19.99 / $200.00 and keeps XOF as F CFA', () => {
    expect(formatCheckoutPrice(19.99, 'USD')).toBe('$19.99');
    expect(formatCheckoutPrice(200, 'USD')).toBe('$200.00');
    expect(formatCheckoutPrice(2000, 'XOF')).toContain('F');
    expect(formatCheckoutPrice(2000, 'XOF')).not.toContain('$');
  });
});
