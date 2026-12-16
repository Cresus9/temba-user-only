import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase-client', () => ({ supabase: { rpc } }));

import { recordWhatsAppMarketingOptIn } from '../whatsappMarketingService';

beforeEach(() => { rpc.mockReset(); });

describe('recordWhatsAppMarketingOptIn', () => {
  it('calls set_whatsapp_marketing_opt_in with the order, the number and the guest token', async () => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    expect(await recordWhatsAppMarketingOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456', guestToken: 'tok' })).toBe(true);
    expect(rpc).toHaveBeenCalledWith('set_whatsapp_marketing_opt_in', { p_order_id: 'o1', p_phone: '+22670123456', p_guest_token: 'tok' });
  });
  it('nothing without consent, order or number', async () => {
    expect(await recordWhatsAppMarketingOptIn({ orderId: 'o1', optIn: false, phone: '+22670123456' })).toBe(false);
    expect(await recordWhatsAppMarketingOptIn({ orderId: null, optIn: true, phone: '+22670123456' })).toBe(false);
    expect(await recordWhatsAppMarketingOptIn({ orderId: 'o1', optIn: true, phone: '' })).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('errors are swallowed', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect(await recordWhatsAppMarketingOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456' })).toBe(false);
    rpc.mockImplementation(() => { throw new Error('network'); });
    expect(await recordWhatsAppMarketingOptIn({ orderId: 'o1', optIn: true, phone: '+22670123456' })).toBe(false);
  });
});
