import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/supabase-client', () => ({ supabase: {}, supabaseUrl: '', supabaseAnonKey: '' }));

import { normalizeReferralConfig } from './referralService';

describe('normalizeReferralConfig', () => {
  it('flattens the { value } entries get-referral-config returns', () => {
    const cfg = normalizeReferralConfig({
      success: true,
      config: {
        program_enabled: { value: false, type: 'boolean' },
        referrer_reward_amount: { value: 500, type: 'number' },
        referee_purchase_bonus: { value: 0, type: 'number' },
      },
    });
    expect(cfg?.program_enabled).toBe(false);
    expect(cfg?.referrer_reward_amount).toBe(500);
    expect(cfg?.referee_purchase_bonus).toBe(0);
  });

  it('keeps plain values as they are', () => {
    const cfg = normalizeReferralConfig({ config: { program_enabled: true, referrer_reward_amount: 750 } });
    expect(cfg?.program_enabled).toBe(true);
    expect(cfg?.referrer_reward_amount).toBe(750);
  });
});
