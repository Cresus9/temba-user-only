import { supabase } from '../lib/supabase-client';

export interface FreeClaimEvent {
  slug: string;
  title: string;
  date?: string | null;
  time?: string | null;
  venue?: string | null;
  location?: string | null;
  city?: string | null;
  image_url?: string | null;
  ticketName?: string | null;
}

export type FreeClaimStatus =
  | 'open'
  | 'exhausted'
  | 'closed'
  | 'not_found'
  | 'rate_limited'
  | 'invalid'
  | 'already_claimed'
  | 'already_reserved'
  | 'created'
  | 'error';

export interface FreeClaimStatusResult {
  status: FreeClaimStatus;
  remaining?: number;
  total?: number;
  event?: FreeClaimEvent;
}

export interface FreeClaimResult {
  status: FreeClaimStatus;
  error?: string;
  fieldErrors?: Record<string, string>;
  ticketId?: string;
  orderId?: string;
  token?: string;
  remaining?: number;
  emailSent?: boolean;
  holder?: string;
  event?: FreeClaimEvent;
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('claim-free-ticket', { body });
  if (data && typeof data === 'object' && 'status' in (data as object)) return data as T;
  if (error) throw new Error('Service momentanément indisponible. Réessayez dans un instant.');
  throw new Error('Réponse inattendue du service.');
}

export function fetchFreeClaimStatus(slug: string): Promise<FreeClaimStatusResult> {
  return invoke<FreeClaimStatusResult>({ action: 'status', slug });
}

export function claimFreeTicket(input: {
  slug: string;
  name: string;
  phone?: string;
  email?: string;
  website?: string;
}): Promise<FreeClaimResult> {
  return invoke<FreeClaimResult>({ action: 'claim', ...input });
}
