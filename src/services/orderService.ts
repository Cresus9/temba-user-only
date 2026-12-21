import { supabase } from '../lib/supabase-client';
import { notificationTriggers } from './notificationTriggers';
import { resolveGuestName, getGuestTicketsByToken, resolveGuestEmail } from './guestTicketService';
import { orderDateFields, sumAllocations, type LineAllocation } from '../utils/lineAllocations';
import { resolveEventRef } from '../lib/attribution/eventRef';
import { attributionCheckoutPayload } from '../utils/referralStorage';
import { withAppAuthRetry } from '../lib/sessionAuth';
import { SessionExpiredError } from '../lib/sessionLifecycle';

export interface CreateOrderInput {
  eventId: string;
  ticketQuantities: { [key: string]: number };
  paymentMethod: string;
  eventDateId?: string | null;
  /** Several dates: one line per (ticket type, date). ticketQuantities must be the per-type sums. */
  lineAllocations?: LineAllocation[] | null;
  paymentDetails?: {
    provider?: string;
    phone?: string;
    cardNumber?: string;
    expiryDate?: string;
    cvv?: string;
  };
}

/**
 * Sends the stored code when the column exists. If the patch is not applied yet,
 * retries without it so a visit that has a code can still pay.
 */
async function insertOrderRow(row: Record<string, unknown>) {
  const eventId = typeof row.event_id === 'string' ? row.event_id : '';
  const attribution = eventId ? attributionCheckoutPayload(await resolveEventRef(eventId)) : {};
  const payload = { ...row, ...attribution };
  const first = await withAppAuthRetry(() => supabase.from('orders').insert(payload).select().single());
  if (first.error && Object.keys(attribution).length && /attribution_/i.test(first.error.message || '')) {
    if (attribution.attribution_code) {
      const second = await supabase
        .from('orders')
        .insert({ ...row, attribution_code: attribution.attribution_code })
        .select()
        .single();
      if (!second.error) return second;
    }
    return supabase.from('orders').insert(row).select().single();
  }
  return first;
}

/** Several-date lines must add up to ticketQuantities, or the order would bill one thing and issue another. */
function checkAllocations(ticketQuantities: { [key: string]: number }, lines: LineAllocation[] | null) {
  if (!lines) return;
  const sums = sumAllocations(lines);
  const keys = new Set([...Object.keys(sums), ...Object.keys(ticketQuantities).filter((key) => Number(ticketQuantities[key]) > 0)]);
  for (const key of keys) {
    if (Number(sums[key] || 0) !== Number(ticketQuantities[key] || 0)) {
      throw new Error('Les billets par date ne correspondent pas à la commande');
    }
  }
}

class OrderService {
  async createOrder(input: CreateOrderInput) {
    try {
      const userResult = await withAppAuthRetry(async () => {
        const { data, error } = await supabase.auth.getUser();
        return { data: data.user, error };
      });
      if (userResult.error) throw userResult.error;
      const user = userResult.data;
      if (!user) throw new SessionExpiredError();

      // Validate input
      if (!input.eventId) throw new Error('ID d\'événement requis');
      if (!input.ticketQuantities || Object.keys(input.ticketQuantities).length === 0) {
        throw new Error('Aucun billet sélectionné');
      }
      if (!input.paymentMethod) throw new Error('Méthode de paiement requise');

      // Get user profile for payment
      const { data: profile } = await supabase
        .from('profiles')
        .select('name, email, phone')
        .eq('user_id', user.id)
        .single();

      if (!profile) throw new Error('Profil utilisateur non trouvé');

      // Calculate total amount
      const { data: ticketTypes } = await supabase
        .from('ticket_types')
        .select('id, price')
        .in('id', Object.keys(input.ticketQuantities));

      if (!ticketTypes) throw new Error('Types de billets non trouvés');

      const totalAmount = ticketTypes.reduce((sum, ticket) => {
        const quantity = input.ticketQuantities[ticket.id] || 0;
        return sum + (ticket.price * quantity);
      }, 0);

      // Get event details
      const { data: event } = await supabase
        .from('events')
        .select('title, currency')
        .eq('id', input.eventId)
        .single();

      if (!event) throw new Error('Événement non trouvé');

      const dateFields = orderDateFields(input.eventDateId, input.lineAllocations);
      checkAllocations(input.ticketQuantities, dateFields.line_allocations);

      // For card payments, we'll create the order via the Edge Function
      // This bypasses RLS issues in production
      let orderData = null;
      if (input.paymentMethod === 'CARD') {
        // Order will be created by the Stripe payment Edge Function
        console.log('Order will be created by Edge Function for card payment');
      } else {
        // For mobile money, create order directly (legacy flow)
        const { data: orderDataDirect, error: orderError } = await insertOrderRow({
            user_id: user.id,
            event_id: input.eventId,
            total: totalAmount,
            status: 'AWAITING_PAYMENT',
            payment_method: input.paymentMethod,
            ticket_quantities: input.ticketQuantities,
            event_date_id: dateFields.event_date_id,
            ...(dateFields.line_allocations ? { line_allocations: dateFields.line_allocations } : {}),
            visible_in_history: false
          });

        if (orderError) throw orderError;
        orderData = orderDataDirect;
      }

      // ═══════════════════════════════════════════════════════
      // ✅ CARD PAYMENTS - Order created by Stripe Edge Function
      // ═══════════════════════════════════════════════════════
      if (input.paymentMethod === 'CARD') {
        return {
          orderId: null, // Will be created by Edge Function
          paymentUrl: undefined,
          paymentToken: undefined,
          success: true,
          ticketQuantities: input.ticketQuantities, // Pass to frontend for Edge Function
          totalAmount: totalAmount
        };
      }

      // ═══════════════════════════════════════════════════════
      // ⚠️ MOBILE MONEY - Order created, payment will be created by pawaPay
      // ═══════════════════════════════════════════════════════
      // For mobile money, order is already created above
      // Payment will be created by pawaPay in CheckoutForm
      // Just return the order ID - pawaPay payment happens separately
      return {
        orderId: orderData.id,
        paymentUrl: undefined, // Will be created by pawaPay
        paymentToken: undefined, // Will be created by pawaPay
        success: true
      };
    } catch (error: any) {
      console.error('Erreur de création de commande:', error);
      if (error?.code === 'SESSION_EXPIRED' || error?.name === 'SessionExpiredError') throw error;
      throw new Error(error.message || 'Échec de la création de la commande');
    }
  }

  // ═══════════════════════════════════════════════════════
  // 🎫 FREE TICKET ORDER - No payment required
  // ═══════════════════════════════════════════════════════
  async createFreeOrder(input: {
    eventId: string;
    ticketQuantities: { [key: string]: number };
    eventDateId?: string | null;
    lineAllocations?: LineAllocation[] | null;
    /** Reuse the same key when retrying the same reservation; the server never creates it twice. */
    idempotencyKey?: string;
  }): Promise<{ success: boolean; orderId?: string; firstTicketId?: string; error?: string }> {
    try {
      const userResult = await withAppAuthRetry(async () => {
        const { data, error: userError } = await supabase.auth.getUser();
        return { data: data.user, error: userError };
      });
      if (userResult.error) throw userResult.error;
      const user = userResult.data;
      if (!user) throw new SessionExpiredError();

      if (!input.eventId) throw new Error('ID d\'événement requis');
      if (!input.ticketQuantities || Object.keys(input.ticketQuantities).length === 0) {
        throw new Error('Aucun billet sélectionné');
      }

      const dateFields = orderDateFields(input.eventDateId, input.lineAllocations);
      checkAllocations(input.ticketQuantities, dateFields.line_allocations);

      // The server checks prices (must be 0), availability, limits, and issues the tickets.
      const { data, error } = await supabase.rpc('create_free_order', {
        p_event_id: input.eventId,
        p_ticket_quantities: input.ticketQuantities,
        p_event_date_id: dateFields.line_allocations ? null : dateFields.event_date_id ?? null,
        p_line_allocations: dateFields.line_allocations ?? null,
        p_idempotency_key: input.idempotencyKey || crypto.randomUUID(),
      });

      if (error) {
        console.error('❌ [FREE ORDER] RPC error:', error);
        throw new Error('Échec de la réservation');
      }
      const res = (data || {}) as { success?: boolean; order_id?: string; first_ticket_id?: string; error?: string };
      if (!res.success || !res.order_id) {
        return { success: false, error: res.error || 'Échec de la réservation' };
      }
      return { success: true, orderId: res.order_id, firstTicketId: res.first_ticket_id };
    } catch (error: any) {
      console.error('❌ [FREE ORDER] Error:', error);
      return {
        success: false,
        error: error.message || 'Échec de la réservation'
      };
    }
  }

  async createGuestOrder(input: {
    email?: string;
    name: string;
    phone?: string;
    eventId: string;
    ticketQuantities: { [key: string]: number };
    paymentMethod: string;
    eventDateId?: string | null;
    lineAllocations?: LineAllocation[] | null;
    paymentDetails?: {
      provider?: string;
      phone?: string;
      cardNumber?: string;
      expiryDate?: string;
      cvv?: string;
    };
  }) {
    try {
      // Input validation
      const resolvedName = resolveGuestName(input.name);
      if (!input.eventId) throw new Error('ID d\'événement requis');
      if (!input.ticketQuantities || Object.keys(input.ticketQuantities).length === 0) {
        throw new Error('Aucun billet sélectionné');
      }
      if (!input.paymentMethod) throw new Error('Méthode de paiement requise');

      const emailTyped = input.email?.trim() || '';
      const emailRegex = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
      if (emailTyped && !emailRegex.test(emailTyped)) throw new Error('Format d\'email invalide');
      const resolvedEmail = resolveGuestEmail(emailTyped, input.phone);
      if (!resolvedEmail) throw new Error('E-mail ou téléphone requis');

      // Validate payment details
      if (input.paymentMethod === 'MOBILE_MONEY') {
        if (!input.paymentDetails?.provider) throw new Error('Fournisseur de paiement requis');
        if (!input.paymentDetails?.phone) throw new Error('Numéro de téléphone requis');
      } else if (input.paymentMethod === 'CARD') {
        if (!input.paymentDetails?.cardNumber) throw new Error('Numéro de carte requis');
        if (!input.paymentDetails?.expiryDate) throw new Error('Date d\'expiration de la carte requise');
        if (!input.paymentDetails?.cvv) throw new Error('CVV de la carte requis');
      }

      const dateFields = orderDateFields(input.eventDateId, input.lineAllocations);
      checkAllocations(input.ticketQuantities, dateFields.line_allocations);

      // Live Paris RPC is 7 args. Named p_event_date_id 404s in PostgREST
      // ("not in the schema cache") even when null. Stash visit date in jsonb.
      const { data, error } = await supabase.rpc('guest_order_processor', {
        p_email: resolvedEmail,
        p_name: resolvedName,
        p_phone: input.phone?.trim(),
        p_event_id: input.eventId,
        p_payment_method: input.paymentMethod,
        p_ticket_quantities: input.ticketQuantities,
        p_payment_details: {
          ...(input.paymentDetails || {}),
          ...(dateFields.event_date_id ? { event_date_id: dateFields.event_date_id } : {}),
          // Several dates ride in the same jsonb (no new RPC argument).
          ...(dateFields.line_allocations ? { line_allocations: dateFields.line_allocations } : {}),
        },
      });

      if (error) {
        console.error('Erreur de base de données:', error);
        throw new Error(error.message || 'Échec de la création de la commande invité');
      }

      if (!data?.success) {
        throw new Error(data?.error || 'Échec du traitement de la commande');
      }

      return {
        orderId: data.order_id,
        token: data.token,
        success: true
      };
    } catch (error: any) {
      console.error('Erreur de création de commande invité:', error);
      throw new Error(error.message || 'Échec de la création de la commande invité');
    }
  }

  async getGuestTickets(token: string) {
    if (!token?.trim()) throw new Error('Jeton requis');
    return getGuestTicketsByToken(token);
  }

  async verifyGuestOrder(token: string) {
    try {
      if (!token?.trim()) throw new Error('Jeton requis');

      const { data, error } = await supabase
        .from('orders')
        .select(`
          id,
          status,
          guest_orders!inner(token)
        `)
        .eq('guest_orders.token', token.trim())
        .single();

      if (error) throw error;

      return {
        success: true,
        orderStatus: data.status
      };
    } catch (error: any) {
      console.error('Erreur de vérification de commande invité:', error);
      throw new Error(error.message || 'Échec de la vérification de la commande invité');
    }
  }
}

export const orderService = new OrderService();
