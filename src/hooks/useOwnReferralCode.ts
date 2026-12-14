import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { referralService } from '../services/referralService';

/**
 * The logged-in user's own active referral code (user_referral_codes), or
 * null when logged out, when the user has none, or while it loads.
 */
export function useOwnReferralCode(): string | null {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) {
      setCode(null);
      return;
    }
    let cancelled = false;
    void referralService.getOwnActiveReferralCode(userId).then((value) => {
      if (!cancelled) setCode(value);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return userId ? code : null;
}
