import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMetaTrackedHost, metaBrowserMatch, resetAddToCartMemory, trackAddToCart, trackInitiateCheckout } from './metaPixel';
import { isTrackedSourceHost, requestSourceHost } from '../../supabase/functions/_shared/metaCapi';

function setHost(host: string) {
  Object.defineProperty(window, 'location', { value: { ...window.location, hostname: host }, writable: true, configurable: true });
}

describe('Meta host guard', () => {
  it('tracks only tembas.com and www.tembas.com', () => {
    expect(isMetaTrackedHost('tembas.com')).toBe(true);
    expect(isMetaTrackedHost('www.tembas.com')).toBe(true);
    expect(isMetaTrackedHost('deploy-preview-12--temba.netlify.app')).toBe(false);
    expect(isMetaTrackedHost('main--temba.netlify.app')).toBe(false);
    expect(isMetaTrackedHost('localhost')).toBe(false);
    expect(isMetaTrackedHost('organisateur.tembas.com')).toBe(false);
  });

  it('CAPI skips browser payments started on another host, keeps app payments', () => {
    expect(isTrackedSourceHost('tembas.com')).toBe(true);
    expect(isTrackedSourceHost('www.tembas.com')).toBe(true);
    expect(isTrackedSourceHost('deploy-preview-3--temba.netlify.app')).toBe(false);
    expect(isTrackedSourceHost('')).toBe(true);
    expect(isTrackedSourceHost(undefined)).toBe(true);
    expect(requestSourceHost(new Request('https://x.test', { headers: { origin: 'https://www.tembas.com' } }))).toBe('www.tembas.com');
    expect(requestSourceHost(new Request('https://x.test', { headers: { referer: 'https://abc--temba.netlify.app/checkout' } }))).toBe('abc--temba.netlify.app');
    expect(requestSourceHost(new Request('https://x.test'))).toBe('');
  });
});

describe('Pixel events', () => {
  const calls: unknown[][] = [];
  beforeEach(() => {
    calls.length = 0;
    resetAddToCartMemory();
    sessionStorage.clear();
    window.fbq = ((...args: unknown[]) => { calls.push(args); }) as any;
    setHost('tembas.com');
  });
  afterEach(() => {
    delete window.fbq;
    vi.restoreAllMocks();
  });

  it('AddToCart sends XOF value for the added units, once per quantity level', () => {
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 't1', unitPrice: 1000, quantity: 1, currency: 'XOF' })).toBe(true);
    expect(calls[0][1]).toBe('AddToCart');
    expect(calls[0][2]).toMatchObject({ value: 1000, currency: 'XOF', content_ids: ['e1'], num_items: 1 });
    // 1 -> 0 -> 1 does not send again
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 't1', unitPrice: 1000, quantity: 1 })).toBe(false);
    // 1 -> 3 sends the 2 added tickets
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 't1', unitPrice: 1000, quantity: 3, currency: 'FCFA' })).toBe(true);
    expect(calls[1][2]).toMatchObject({ value: 2000, currency: 'XOF', num_items: 2 });
    // another tier is separate
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 'vip', unitPrice: 3000, quantity: 1 })).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('sends nothing on a preview host', () => {
    setHost('deploy-preview-9--temba.netlify.app');
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 't1', unitPrice: 1000, quantity: 1 })).toBe(false);
    trackInitiateCheckout({ eventId: 'e1', value: 1000, numItems: 1 });
    document.cookie = '_fbp=fb.1.123.456';
    expect(metaBrowserMatch()).toEqual({});
    expect(calls).toHaveLength(0);
  });

  it('InitiateCheckout fires once with value and XOF', () => {
    trackInitiateCheckout({ eventId: 'e1', value: 1000, currency: 'XOF', numItems: 1 });
    trackInitiateCheckout({ eventId: 'e1', value: 1000, currency: 'XOF', numItems: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe('InitiateCheckout');
    expect(calls[0][2]).toMatchObject({ value: 1000, currency: 'XOF', num_items: 1 });
  });
});
