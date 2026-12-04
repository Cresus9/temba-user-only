import { describe, expect, it } from 'vitest';
import { isPromotionsEnabled, withPromotionsEnabled, PROMOTIONS_OPT_OUT } from '../promoPreference';

describe('promoPreference', () => {
  it('defaults to enabled (push acceptance is enough; no separate opt-in)', () => {
    expect(isPromotionsEnabled(undefined)).toBe(true);
    expect(isPromotionsEnabled([])).toBe(true);
    expect(isPromotionsEnabled(['EVENT_REMINDER', 'promotions'])).toBe(true);
  });
  it('treats promotions_off as an explicit opt-out', () => {
    expect(isPromotionsEnabled([PROMOTIONS_OPT_OUT])).toBe(false);
    expect(withPromotionsEnabled(['EVENT_REMINDER', 'promotions'], false)).toEqual(['EVENT_REMINDER', PROMOTIONS_OPT_OUT]);
    expect(withPromotionsEnabled(['EVENT_REMINDER', PROMOTIONS_OPT_OUT], true)).toEqual(['EVENT_REMINDER']);
  });
});
