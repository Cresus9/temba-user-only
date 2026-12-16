import { supabase } from '../lib/supabase-client';

/**
 * Records the marketing consent (« Recevoir les nouveaux événements Temba sur WhatsApp ») through the
 * set_whatsapp_marketing_opt_in RPC. Only called when the buyer ticked the box.
 * Never blocks or breaks checkout: errors are swallowed and it gives up after a short timeout.
 */
export interface RecordMarketingOptInInput {
  orderId: string | null | undefined;
  optIn: boolean;
  /** International number, e.g. +22670123456. */
  phone?: string | null;
  guestToken?: string | null;
}

const TIMEOUT_MS = 3000;

export async function recordWhatsAppMarketingOptIn(input: RecordMarketingOptInInput): Promise<boolean> {
  if (!input.orderId || !input.optIn || !input.phone) return false;
  try {
    const call = supabase
      .rpc('set_whatsapp_marketing_opt_in', {
        p_order_id: input.orderId,
        p_phone: input.phone,
        p_guest_token: input.guestToken || null,
      })
      .then(({ data, error }) => !error && (data as { success?: boolean } | null)?.success === true);
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), TIMEOUT_MS));
    return await Promise.race([call, timeout]);
  } catch {
    return false;
  }
}
