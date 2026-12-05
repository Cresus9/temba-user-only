import { supabase } from '../lib/supabase-client';

/**
 * Records "send my tickets on WhatsApp" for an order, through the set_order_whatsapp_opt_in RPC.
 *
 * Never blocks or breaks checkout:
 *  - If the RPC does not exist yet (migration not applied) or fails, the error is swallowed.
 *  - It gives up after a short timeout, so a slow network cannot delay the payment step.
 * Guests pass the guest token returned with the order; signed-in buyers need nothing more.
 */
export interface RecordWhatsAppOptInInput {
  orderId: string | null | undefined;
  optIn: boolean;
  /** International number the buyer chose, e.g. +22670123456. */
  phone?: string | null;
  guestToken?: string | null;
}

const OPT_IN_TIMEOUT_MS = 3000;

export async function recordWhatsAppOptIn(input: RecordWhatsAppOptInInput): Promise<boolean> {
  // Opt-out is the default stored on the order, so there is nothing to write.
  if (!input.orderId || !input.optIn) return false;
  try {
    const call = supabase
      .rpc('set_order_whatsapp_opt_in', {
        p_order_id: input.orderId,
        p_opt_in: true,
        p_phone: input.phone || null,
        p_guest_token: input.guestToken || null,
      })
      .then(({ data, error }) => !error && (data as { success?: boolean } | null)?.success === true);
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), OPT_IN_TIMEOUT_MS));
    return await Promise.race([call, timeout]);
  } catch {
    return false;
  }
}
