/**
 * Live from-prices (`event_from_prices`), the same view the mobile app reads.
 * Fails soft: on any error the map is empty and cards keep their current price.
 */
import { supabase } from '../lib/supabase-client';
import { eventFromPriceMap, type EventFromPrice } from '../utils/eventFromPrices';

const CACHE_MS = 60_000;
let cache: { at: number; promise: Promise<Map<string, EventFromPrice>> } | null = null;

async function load(): Promise<Map<string, EventFromPrice>> {
  try {
    const { data, error } = await supabase
      .from('event_from_prices')
      .select('event_id,from_price,from_original_price,from_discount_percent,from_tier_label,promo_ends_at,has_promo');
    if (error) return new Map();
    return eventFromPriceMap(data);
  } catch {
    return new Map();
  }
}

/** Shared by every card; re-read at most once a minute. */
export function fetchEventFromPrices(force = false): Promise<Map<string, EventFromPrice>> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.promise;
  const promise = load();
  cache = { at: Date.now(), promise };
  return promise;
}
