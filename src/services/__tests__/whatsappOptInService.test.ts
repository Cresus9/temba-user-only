import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase-client', () => ({ supabase: { rpc } }));

import { recordWhatsAppOptIn } from '../whatsappOptInService';

beforeEach(() => { rpc.mockReset(); });
afterEach(() => vi.useRealTimers());

describe('recordWhatsAppOptIn', () => {
  it('calls the RPC with the order, the number and the guest token', async () => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    const ok = await recordWhatsAppOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456', guestToken: 'tok' });
    expect(ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('set_order_whatsapp_opt_in', {
      p_order_id: 'o1', p_opt_in: true, p_phone: '+22670123456', p_guest_token: 'tok',
    });
  });

  it('signed-in buyer: no guest token needed', async () => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    await recordWhatsAppOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456' });
    expect(rpc.mock.calls[0][1].p_guest_token).toBeNull();
  });

  it('does nothing without an order or without opt-in (opt-out is the stored default)', async () => {
    expect(await recordWhatsAppOptIn({ orderId: null, optIn: true })).toBe(false);
    expect(await recordWhatsAppOptIn({ orderId: 'o1', optIn: false })).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('migration not applied yet (RPC missing): swallowed, returns false', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    await expect(recordWhatsAppOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456' })).resolves.toBe(false);
  });

  it('a thrown network error is swallowed', async () => {
    rpc.mockImplementation(() => { throw new Error('network'); });
    await expect(recordWhatsAppOptIn({ orderId: 'o1', optIn: true })).resolves.toBe(false);
  });

  it('a hanging call gives up after 3 seconds so payment is never delayed longer', async () => {
    vi.useFakeTimers();
    rpc.mockReturnValue(new Promise(() => {}));
    const pending = recordWhatsAppOptIn({ orderId: 'o1', optIn: true });
    await vi.advanceTimersByTimeAsync(3100);
    await expect(pending).resolves.toBe(false);
  });
});
