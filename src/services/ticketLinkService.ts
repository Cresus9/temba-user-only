import { supabase, supabaseAnonKey, supabaseUrl } from '../lib/supabase-client';

/** Ticket link (tembas.com/t/:token): one link per order, sent on WhatsApp. */
export type TicketLinkState = 'valid' | 'scanned' | 'transferred' | 'cancelled';

export interface TicketLinkTicket {
  key: string;
  /** Present only while the ticket can enter: the QR is drawn from it with ticketQrPayload(). */
  id: string | null;
  code: string;
  state: TicketLinkState;
  ticket_type_name: string | null;
  price: number | null;
  event_date: string | null;
  event_time: string | null;
}

export interface TicketLinkPayload {
  found: true;
  orderRef: string;
  orderCancelled: boolean;
  holder: string | null;
  viewer: 'owner' | 'other_account' | 'anonymous';
  claimable: boolean;
  claim: 'match' | 'mismatch' | null;
  event: {
    title: string;
    date: string | null;
    time: string | null;
    venue: string | null;
    location: string | null;
    city: string | null;
    image_url: string | null;
    timezone: string | null;
  };
  tickets: TicketLinkTicket[];
}

export type TicketLinkResult = TicketLinkPayload | { found: false };

export type TicketLinkClaim =
  | { result: 'claimed'; count: number }
  | { result: 'already_owner' | 'mismatch' | 'not_claimable' | 'invalid' | 'unauthenticated' };

export const TICKET_LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

async function call(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const { data } = await supabase.auth.getSession();
  const bearer = data.session?.access_token || supabaseAnonKey;
  const res = await fetch(`${supabaseUrl}/functions/v1/ticket-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: supabaseAnonKey, Authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  });
  const json: Record<string, unknown> = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

export async function loadTicketLink(token: string): Promise<TicketLinkResult> {
  if (!TICKET_LINK_TOKEN_RE.test(token)) return { found: false };
  const { status, json } = await call({ token });
  if (status === 404 || json?.found === false) return { found: false };
  if (status !== 200 || !json?.found) throw new Error(typeof json?.error === 'string' && json.error ? json.error : 'Impossible de charger les billets. Réessayez.');
  return json as unknown as TicketLinkPayload;
}

export async function claimTicketLink(token: string): Promise<TicketLinkClaim> {
  const { json } = await call({ token, action: 'claim' });
  if (json?.result) return json as unknown as TicketLinkClaim;
  throw new Error(typeof json?.error === 'string' && json.error ? json.error : 'Enregistrement impossible. Réessayez.');
}
