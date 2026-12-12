import { describe, it, expect, vi, beforeEach } from 'vitest';

const captureEvent = vi.fn();
vi.mock('../monitoring', () => ({ captureEvent: (...a: unknown[]) => captureEvent(...a) }));

import { trackCheckoutEvent } from '../checkoutAnalytics';

beforeEach(() => captureEvent.mockClear());

describe('trackCheckoutEvent', () => {
  it('sends only whitelisted fields, never phone, e-mail or OTP', () => {
    trackCheckoutEvent('payment_failed', {
      provider: 'orange',
      error_code: 'INVALID_OTP_CODE',
      amount: 45000,
      phone: '22670123456',
      email: 'a@b.c',
      preAuthorisationCode: '123456',
    } as any);
    expect(captureEvent).toHaveBeenCalledTimes(1);
    const [name, props] = captureEvent.mock.calls[0];
    expect(name).toBe('payment_failed');
    expect(props).toEqual({ funnel: 'checkout', provider: 'orange', error_code: 'INVALID_OTP_CODE', amount: 45000 });
    expect(JSON.stringify(props)).not.toMatch(/2267|@|123456/);
  });

  it('never throws', () => {
    captureEvent.mockImplementationOnce(() => { throw new Error('boom'); });
    expect(() => trackCheckoutEvent('checkout_started', {})).not.toThrow();
  });
});
