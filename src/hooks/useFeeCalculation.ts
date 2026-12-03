import { useEffect, useMemo, useState } from 'react';
import { ServiceFeeResult, ServiceFeeSelection, ZERO_SERVICE_FEES } from '../services/serviceFeeService';

/** Buyer fees are not charged. The hook stays so existing checkout screens keep compiling. */
export function useFeeCalculation(eventId: string | undefined, selections: ServiceFeeSelection[]) {
  const [fees, setFees] = useState<ServiceFeeResult>({ ...ZERO_SERVICE_FEES });
  const [loading] = useState(false);
  const [error] = useState<string | null>(null);

  const depsKey = useMemo(() => JSON.stringify({ eventId, selections }), [eventId, selections]);

  useEffect(() => {
    setFees({ ...ZERO_SERVICE_FEES });
  }, [depsKey]);

  return { fees, loading, error };
}
