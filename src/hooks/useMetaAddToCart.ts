import { useEffect, useRef } from 'react';
import { trackAddToCart } from '../lib/metaPixel';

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
}
