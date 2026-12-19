import { describe, it, expect, vi, beforeEach } from 'vitest';

const captureEvent = vi.fn();
const capturePageview = vi.fn();
vi.mock('../monitoring', () => ({
  captureEvent: (...a: unknown[]) => captureEvent(...a),
  capturePageview: (...a: unknown[]) => capturePageview(...a),
}));

async function load() {
  vi.resetModules();
  return import('../pageAnalytics');
}

beforeEach(() => {
  captureEvent.mockClear();
  capturePageview.mockClear();
  localStorage.clear();
});

describe('trackRoutePageview', () => {
  it('sends the first load and each pathname change once', async () => {
    const { trackRoutePageview } = await load();
    trackRoutePageview('/', 'POP');
    trackRoutePageview('/', 'POP');
    trackRoutePageview('/e/festival-de-la-zone-1', 'PUSH');
    trackRoutePageview('/checkout', 'PUSH');
    expect(capturePageview).toHaveBeenCalledTimes(3);
    expect(capturePageview.mock.calls[1][0]).toEqual({ $prev_pageview_pathname: '/' });
  });

  it('does not count the canonical /events/:id -> /e/:slug replace twice', async () => {
    const { trackRoutePageview } = await load();
    trackRoutePageview('/events/6a79a2b6', 'POP');
    trackRoutePageview('/e/festival-de-la-zone-1', 'REPLACE');
    expect(capturePageview).toHaveBeenCalledTimes(1);
    // Next real navigation is counted, with the canonical page as previous.
    trackRoutePageview('/checkout', 'PUSH');
    expect(capturePageview).toHaveBeenCalledTimes(2);
    expect(capturePageview.mock.calls[1][0]).toEqual({ $prev_pageview_pathname: '/e/festival-de-la-zone-1' });
  });

  it('counts a pushed navigation between event pages', async () => {
    const { trackRoutePageview } = await load();
    trackRoutePageview('/e/one', 'POP');
    trackRoutePageview('/e/two', 'PUSH');
    expect(capturePageview).toHaveBeenCalledTimes(2);
  });
});

describe('trackEventPageViewed', () => {
  it('sends event_id and slug once, only on the canonical /e/ URL', async () => {
    const { trackEventPageViewed } = await load();
    trackEventPageViewed({ pathname: '/events/abc', eventId: 'abc', slug: 'show' });
    expect(captureEvent).not.toHaveBeenCalled();
    trackEventPageViewed({ pathname: '/e/show', eventId: 'abc', slug: 'show', title: 'Show' });
    trackEventPageViewed({ pathname: '/e/show', eventId: 'abc', slug: 'show', title: 'Show' });
    expect(captureEvent).toHaveBeenCalledTimes(1);
    expect(captureEvent).toHaveBeenCalledWith('event_page_viewed', {
      event_id: 'abc',
      slug: 'show',
      event_title: 'Show',
      funnel: 'checkout',
    });
  });
});

describe('trackOrderCompleted', () => {
  it('sends order_completed once per order across pages and reloads', async () => {
    let mod = await load();
    mod.trackOrderCompleted({ orderId: 'order-1', source: 'payment_status' });
    mod.trackOrderCompleted({ orderId: 'order-1', eventId: 'order-1', numItems: 2, source: 'guest_tickets' });
    mod = await load(); // simulated reload: remembered in localStorage
    mod.trackOrderCompleted({ orderId: 'order-1', source: 'booking_confirmation' });
    expect(captureEvent).toHaveBeenCalledTimes(1);
    expect(captureEvent).toHaveBeenCalledWith('order_completed', {
      order_id: 'order-1',
      source: 'payment_status',
      funnel: 'checkout',
    });
  });

  it('includes event, amount and currency when the page has them, and ignores empty ids', async () => {
    const { trackOrderCompleted } = await load();
    trackOrderCompleted({ orderId: '', source: 'payment_status' });
    trackOrderCompleted({
      orderId: 'order-2',
      eventId: 'event-9',
      amount: 5000,
      currency: 'XOF',
      numItems: 1,
      source: 'booking_confirmation',
    });
    expect(captureEvent).toHaveBeenCalledTimes(1);
    expect(captureEvent.mock.calls[0][1]).toMatchObject({
      order_id: 'order-2',
      event_id: 'event-9',
      amount: 5000,
      currency: 'XOF',
      num_items: 1,
    });
  });
});
