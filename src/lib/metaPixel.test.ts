import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureFbcCookie, isMetaTrackedHost, metaBrowserMatch, primeAddToCart, rememberMetaOrder, resetAddToCartMemory, trackAddToCart, trackInitiateCheckout, trackPurchase } from './metaPixel';
import { isMetaInAppBrowser } from '../utils/inAppBrowser';
import { isTrackedSourceHost, requestSourceHost } from '../../supabase/functions/_shared/metaCapi';

function setHost(host: string, search = '') {
  Object.defineProperty(window, 'location', { value: { ...window.location, hostname: host, search }, writable: true, configurable: true });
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
    expect(calls[0][2]).toMatchObject({ value: 1000, currency: 'XOF', content_ids: ['t1'], content_type: 'product', num_items: 1 });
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

  it('each + tap sends only that tap, never the cart total', () => {
    const values: number[] = [];
    for (const q of [1, 2, 3, 4]) {
      trackAddToCart({ eventId: 'e1', ticketTypeId: 'vip', unitPrice: 3000, quantity: q, currency: 'XOF' });
      values.push((calls[calls.length - 1][2] as any).value);
    }
    expect(values).toEqual([3000, 3000, 3000, 3000]);
    expect(typeof values[0]).toBe('number');
  });

  it('two dates bought together count both lines for the tap', () => {
    trackAddToCart({ eventId: 'e1', ticketTypeId: 't1', unitPrice: 1000, quantity: 1, lines: 2 });
    expect(calls[0][2]).toMatchObject({ value: 2000, num_items: 2 });
  });

  it('IC uses ticket type ids, a per-session eventID and fires once per event', () => {
    trackInitiateCheckout({ eventId: 'e1', value: 4000, numItems: 2, contentIds: ['t1', 'vip'] });
    trackInitiateCheckout({ eventId: 'e1', value: 5000, numItems: 3, contentIds: ['t1', 'vip'] });
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toMatchObject({ content_ids: ['t1', 'vip'], content_type: 'product', value: 4000, currency: 'XOF', num_items: 2 });
    expect((calls[0][3] as any).eventID).toMatch(/^ic_e1_/);
    expect(sessionStorage.getItem('temba_fbq_ic_e1')).toBe((calls[0][3] as any).eventID);
  });

  it('Purchase uses the remembered ticket type ids and XOF', () => {
    rememberMetaOrder({ orderId: 'o1', eventId: 'e1', value: 3000, currency: 'XOF', numItems: 1, contentIds: ['vip'] });
    trackPurchase({ orderId: 'o1' });
    expect(calls[0][1]).toBe('Purchase');
    expect(calls[0][2]).toMatchObject({ content_ids: ['vip'], content_type: 'product', num_items: 1, currency: 'XOF', value: 3000 });
    expect((calls[0][3] as any).eventID).toBe('o1');
  });

  it('sets _fbc from fbclid only when missing, on tembas.com only', () => {
    document.cookie = '_fbc=; max-age=0; path=/';
    setHost('tembas.com', '?fbclid=AbC_123-x');
    const value = ensureFbcCookie();
    expect(value).toMatch(/^fb\.1\.\d{13}\.AbC_123-x$/);
    setHost('deploy-preview-1--temba.netlify.app', '?fbclid=zzz');
    expect(ensureFbcCookie()).toBeUndefined();
    setHost('tembas.com', '');
    expect(metaBrowserMatch().client_user_agent).toBeTruthy();
  });

  it('preselect does not fire AddToCart; a later + tap sends only that tap', () => {
    primeAddToCart('e1', 'standard', 1);
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 'standard', unitPrice: 1000, quantity: 1, currency: 'XOF' })).toBe(false);
    expect(calls).toHaveLength(0);
    expect(trackAddToCart({ eventId: 'e1', ticketTypeId: 'standard', unitPrice: 1000, quantity: 2, currency: 'XOF' })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toMatchObject({ value: 1000, currency: 'XOF', content_ids: ['standard'], num_items: 1 });
  });

  it('detects Facebook and Instagram in-app browsers', () => {
    expect(isMetaInAppBrowser('Mozilla/5.0 (Linux; Android 12) [FB_IAB/FB4A;FBAV/450.0]')).toBe(true);
    expect(isMetaInAppBrowser('Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/440]')).toBe(true);
    expect(isMetaInAppBrowser('Mozilla/5.0 (iPhone) Instagram 300.0')).toBe(true);
    expect(isMetaInAppBrowser('Mozilla/5.0 (Linux; Android 12) Chrome/120 Mobile Safari/537.36')).toBe(false);
  });
});
