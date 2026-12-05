import { useCallback, useEffect, useRef } from 'react';
import { primeAddToCart, trackAddToCart } from '../lib/metaPixel';

/**
 * Sends Meta AddToCart when a ticket quantity goes up in a ticket panel.
 * Watches the quantity state, so it works with any +/- handler.
 */
export function useMetaAddToCart(
  eventId: string | undefined,
  qty: Record<string, number>,
  unitPrice: (ticketTypeId: string) => number,
  currency?: string | null,
  lines = 1,
) {
  const previous = useRef<Record<string, number>>({});
  const priceRef = useRef(unitPrice);
  priceRef.current = unitPrice;
  const linesRef = useRef(lines);
  linesRef.current = lines;

  // Mark quantities that were set by the page (preselect), not by a tap.
  const ignoreQuantities = useCallback((next: Record<string, number>) => {
    previous.current = { ...previous.current, ...next };
    if (!eventId) return;
    Object.entries(next).forEach(([ticketTypeId, quantity]) => {
      primeAddToCart(eventId, ticketTypeId, Number(quantity));
    });
  }, [eventId]);

  useEffect(() => {
    const before = previous.current;
    previous.current = { ...qty };
    if (!eventId) return;
    Object.entries(qty).forEach(([ticketTypeId, quantity]) => {
      if (Number(quantity) > Number(before[ticketTypeId] || 0)) {
        trackAddToCart({
          eventId,
          ticketTypeId,
          unitPrice: priceRef.current(ticketTypeId),
          quantity: Number(quantity),
          currency,
          lines: linesRef.current,
        });
      }
    });
  }, [eventId, qty, currency]);

  return ignoreQuantities;
}
