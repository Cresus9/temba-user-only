import { supabase } from '../lib/supabase-client';

/**
 * Stores the checkout phone on the order (set_order_whatsapp_opt_in) so ticket delivery can use it first.
 * Paid orders are sent on WhatsApp whenever any valid phone resolves, even if this call never runs.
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
  // No number to store: paid delivery still resolves a phone later from the payment or the profile.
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
