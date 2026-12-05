import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { resetAddToCartMemory } from '../lib/metaPixel';
import { useMetaAddToCart } from './useMetaAddToCart';

function setHost(host: string) {
  Object.defineProperty(window, 'location', { value: { ...window.location, hostname: host }, writable: true, configurable: true });
}

describe('useMetaAddToCart preselect', () => {
  const calls: unknown[][] = [];
  beforeEach(() => {
    calls.length = 0;
    resetAddToCartMemory();
    window.fbq = ((...args: unknown[]) => { calls.push(args); }) as any;
    setHost('tembas.com');
  });
  afterEach(() => {
    delete window.fbq;
  });

  it('does not fire AddToCart when the page preselects quantity 1', () => {
    const prices = (id: string) => (id === 'standard' ? 1000 : 0);
    const { result, rerender } = renderHook(
      ({ qty }: { qty: Record<string, number> }) => useMetaAddToCart('e1', qty, prices, 'XOF'),
      { initialProps: { qty: {} as Record<string, number> } },
    );
    act(() => {
      result.current({ standard: 1 });
    });
    rerender({ qty: { standard: 1 } });
    expect(calls.filter((c) => c[1] === 'AddToCart')).toHaveLength(0);

    rerender({ qty: { standard: 2 } });
    const atc = calls.filter((c) => c[1] === 'AddToCart');
    expect(atc).toHaveLength(1);
    expect(atc[0][2]).toMatchObject({ value: 1000, currency: 'XOF', content_ids: ['standard'], num_items: 1 });
  });
});
