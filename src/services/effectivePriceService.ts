/**
 * Reads the server's effective ticket prices (Phase 2).
 * Fails softly: without the migration, or on any error, the maps are empty and
 * the app keeps showing and charging the regular ticket_types.price.
 */
import { supabase } from '../lib/supabase-client';
import { normalizeEffectivePrices, type EffectivePrice } from '../utils/effectivePrice';

const SHORT_CACHE_MS = 30_000;
let promoCache: { at: number; map: Map<string, EffectivePrice> } | null = null;

/** ticket_type_id -> effective price (every id asked for that the server answered). */
export async function fetchEffectivePrices(
  ticketTypeIds: string[],
  eventDateId?: string | null,
): Promise<Map<string, EffectivePrice>> {
  const ids = Array.from(new Set(ticketTypeIds.filter(Boolean)));
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await supabase.rpc('get_effective_prices', {
      p_ticket_type_ids: ids,
      p_event_date_id: eventDateId ?? null,
    });
    if (error) return new Map();
    return normalizeEffectivePrices(data);
  } catch {
    return new Map();
  }
}

/** Only the live promos: small payload for listing cards. Cached for 30 s. */
export async function fetchActivePromos(force = false): Promise<Map<string, EffectivePrice>> {
  if (!force && promoCache && Date.now() - promoCache.at < SHORT_CACHE_MS) return promoCache.map;
  try {
    const { data, error } = await supabase.rpc('get_active_ticket_promos');
    const map = error ? new Map<string, EffectivePrice>() : normalizeEffectivePrices(data);
    promoCache = { at: Date.now(), map };
    return map;
  } catch {
    return new Map();
  }
}
