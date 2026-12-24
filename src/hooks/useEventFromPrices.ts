import { useEffect, useSyncExternalStore } from 'react';
import { fetchEventFromPrices } from '../services/eventFromPricesService';
import type { EventFromPrice } from '../utils/eventFromPrices';

type FromPriceMap = Map<string, EventFromPrice>;
const EMPTY: FromPriceMap = new Map();
let current: FromPriceMap = EMPTY;
let lastLoad = 0;
const listeners = new Set<() => void>();

function refresh() {
  if (Date.now() - lastLoad < 60_000) return;
  lastLoad = Date.now();
  void fetchEventFromPrices().then((map) => {
    current = map;
    listeners.forEach((listener) => listener());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Live `event_from_prices` rows, shared by every card on the page. */
export function useEventFromPrices(): FromPriceMap {
  useEffect(() => {
    refresh();
  }, []);
  return useSyncExternalStore(subscribe, () => current, () => EMPTY);
}
