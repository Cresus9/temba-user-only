import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../lib/supabase-client', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

import { fetchActivePromos, fetchEffectivePrices } from '../effectivePriceService';

const row = { ticket_type_id: 'a', price: 3500, original_price: 5000, discount_percent: 30, tier_label: 'Prévente', ends_at: '2026-12-20T00:00:00Z', is_promo: true };

describe('effectivePriceService fallback', () => {
  beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: [], error: null }); });

  it('returns server prices', async () => {
    rpc.mockResolvedValue({ data: [row], error: null });
    const map = await fetchEffectivePrices(['a', 'a'], null);
    expect(map.get('a')?.price).toBe(3500);
    expect(rpc).toHaveBeenCalledWith('get_effective_prices', { p_ticket_type_ids: ['a'], p_event_date_id: null });
  });
  it('is empty when the function does not exist yet', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'function not found' } });
    expect((await fetchEffectivePrices(['a'])).size).toBe(0);
  });
  it('is empty when the call throws', async () => {
    rpc.mockRejectedValueOnce(new Error('network'));
    expect((await fetchEffectivePrices(['a'])).size).toBe(0);
  });
  it('does not call the server without ids', async () => {
    expect((await fetchEffectivePrices([])).size).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('active promos: error gives an empty map', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'nope' } });
    expect((await fetchActivePromos(true)).size).toBe(0);
  });
});
