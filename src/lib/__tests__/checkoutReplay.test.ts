import { describe, it, expect, vi, beforeEach } from 'vitest';

const startSessionReplay = vi.fn();
const stopSessionReplay = vi.fn();
vi.mock('../monitoring', () => ({
  startSessionReplay: () => startSessionReplay(),
  stopSessionReplay: () => stopSessionReplay(),
}));

async function load() {
  vi.resetModules();
  return import('../checkoutReplay');
}

beforeEach(() => {
  startSessionReplay.mockClear();
  stopSessionReplay.mockClear();
});

describe('isReplayRoute', () => {
  it('matches checkout, payment and free-claim pages only', async () => {
    const { isReplayRoute } = await load();
    for (const p of ['/checkout', '/payment/abc', '/payment/success', '/payment/cancelled', '/billet-offert/festival-de-la-zone-1-5e-edition-6a79a2b6']) {
      expect(isReplayRoute(p), p).toBe(true);
    }
    for (const p of ['/', '/events', '/e/festival-de-la-zone-1-5e-edition-6a79a2b6', '/booking/confirmation/abc', '/guest/tickets/tok', '/profile', '/checkoutx', '/payments']) {
      expect(isReplayRoute(p), p).toBe(false);
    }
  });
});

describe('updateCheckoutReplay', () => {
  it('starts on entering checkout and stops on leaving', async () => {
    const { updateCheckoutReplay } = await load();
    updateCheckoutReplay('/');
    expect(startSessionReplay).not.toHaveBeenCalled();
    updateCheckoutReplay('/e/show');
    updateCheckoutReplay('/checkout');
    updateCheckoutReplay('/checkout');
    updateCheckoutReplay('/payment/pay-1');
    expect(startSessionReplay).toHaveBeenCalledTimes(1);
    expect(stopSessionReplay).not.toHaveBeenCalled();
    updateCheckoutReplay('/booking/confirmation/order-1');
    expect(stopSessionReplay).toHaveBeenCalledTimes(1);
  });

  it('records the claim page and stops afterwards', async () => {
    const { updateCheckoutReplay } = await load();
    updateCheckoutReplay('/billet-offert/zone-1');
    expect(startSessionReplay).toHaveBeenCalledTimes(1);
    updateCheckoutReplay('/guest/tickets/secret');
    expect(stopSessionReplay).toHaveBeenCalledTimes(1);
  });
});
