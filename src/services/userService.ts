import { supabase } from '../lib/supabase-client';
import { fetchUserCreditBalanceFromSupabase } from './creditService';
import { calendarDayInZone } from '../utils/formatters';
import { eventToday } from '../utils/eventDisplay';
import { withAppAuthRetry } from '../lib/sessionAuth';
import { SessionExpiredError } from '../lib/sessionLifecycle';

export interface Profile {
  id: string;
  user_id: string;
  name: string;
  email: string;
  phone?: string;
  location?: string;
  bio?: string;
  role: string;
  status: string;
}

class UserService {
  async getProfile(): Promise<Profile | null> {
    const userResult = await withAppAuthRetry(async () => {
      const { data, error } = await supabase.auth.getUser();
      return { data: data.user, error };
    });
    if (userResult.error) throw userResult.error;
    const user = userResult.data;
    if (!user) throw new SessionExpiredError();

    const { data, error } = await withAppAuthRetry(() =>
      supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .single()
    );

    if (error) throw error;
    return data;
  }

  async updateProfile(updates: Partial<Profile>): Promise<Profile> {
    const userResult = await withAppAuthRetry(async () => {
      const { data, error } = await supabase.auth.getUser();
      return { data: data.user, error };
    });
    if (userResult.error) throw userResult.error;
    const user = userResult.data;
    if (!user) throw new SessionExpiredError();

    const { data, error } = await withAppAuthRetry(() =>
      supabase
        .from('profiles')
        .update(updates)
        .eq('user_id', user.id)
        .select()
        .single()
    );

    if (error) throw error;
    return data;
  }

  async getDashboardData(): Promise<DashboardStats> {
    const userResult = await withAppAuthRetry(async () => {
      const { data, error } = await supabase.auth.getUser();
      return { data: data.user, error };
    });
    if (userResult.error) throw userResult.error;
    const user = userResult.data;
    if (!user) throw new SessionExpiredError();

    const today = calendarDayInZone();

    const { data: allTickets, error: ticketsError } = await withAppAuthRetry(() => supabase
      .from('tickets')
      .select(`
        id,
        status,
        scanned_at,
        qr_code,
        ticket_type:ticket_types(name, price),
        event:events!inner(
          id,
          title,
          date,
          time,
          location,
          city,
          timezone,
          image_url,
          status,
          slug
        )
      `)
      .eq('user_id', user.id)
      .eq('status', 'VALID')
      .is('scanned_at', null));

    if (ticketsError) throw ticketsError;

    // Get transferred ticket IDs
    const ticketIds = allTickets?.map(ticket => ticket.id) || [];
    let transferredTicketIds: string[] = [];
    
    if (ticketIds.length > 0) {
      const { data: transfers } = await supabase
        .from('ticket_transfers')
        .select('ticket_id')
        .in('ticket_id', ticketIds)
        .eq('status', 'COMPLETED');
      
      transferredTicketIds = transfers?.map(t => t.ticket_id) || [];
    }

    // Filter out transferred tickets
    const userTickets = (allTickets || []).filter((ticket) => !transferredTicketIds.includes(ticket.id));
    type EventRow = { date?: string; title?: string; time?: string; location?: string; city?: string; image_url?: string; id?: string; slug?: string };
    const eventOf = (ticket: { event: unknown }): EventRow | null => {
      const event = ticket.event as EventRow | EventRow[] | null;
      if (!event) return null;
      return Array.isArray(event) ? event[0] ?? null : event;
    };
    const typeOf = (ticket: { ticket_type?: unknown }) => {
      const type = ticket.ticket_type as { name?: string } | { name?: string }[] | null | undefined;
      return Array.isArray(type) ? type[0] : type;
    };
    const dayOf = (ticket: { event: unknown }) => String(eventOf(ticket)?.date || '').split('T')[0];
    const todayOf = (ticket: { event: unknown }) => eventToday((eventOf(ticket) ?? {}) as { timezone?: string | null }, today);
    const upcomingTickets = userTickets.filter((ticket) => dayOf(ticket) >= todayOf(ticket));
    const pastTickets = userTickets.filter((ticket) => dayOf(ticket) && dayOf(ticket) < todayOf(ticket));
    const totalTickets = userTickets.length;
    const sortedUpcoming = [...upcomingTickets].sort((a, b) => dayOf(a).localeCompare(dayOf(b)));
    const soonest = sortedUpcoming[0];
    const soonestEvent = soonest ? eventOf(soonest) : null;
    const sameEvent = soonestEvent?.id
      ? sortedUpcoming.filter((ticket) => eventOf(ticket)?.id === soonestEvent.id)
      : [];
    const passes = sortedUpcoming.slice(0, 4).map((ticket) => {
      const event = eventOf(ticket);
      return {
        id: ticket.id,
        title: event?.title || '',
        date: event?.date || '',
        time: event?.time || '',
        location: event?.location || '',
        city: event?.city || '',
        image: event?.image_url || '',
        category: typeOf(ticket)?.name || 'Billet',
        qr: (ticket as { qr_code?: string }).qr_code || ticket.id,
      };
    });

    // Spent = completed orders only. Cancelled and refunded orders are excluded.
    const { data: userOrders, error: ordersError } = await supabase
      .from('orders')
      .select('id, total, status')
      .eq('user_id', user.id)
      .eq('status', 'COMPLETED');

    if (ordersError) throw ordersError;

    const completedIds = (userOrders || []).map((order) => order.id).filter(Boolean);
    let refundedIds = new Set<string>();
    if (completedIds.length > 0) {
      const { data: refunds, error: refundError } = await supabase
        .from('refunds')
        .select('order_id')
        .in('order_id', completedIds);
      if (!refundError) {
        refundedIds = new Set((refunds || []).map((row) => String(row.order_id)));
      }
    }

    const totalSpent = (userOrders || [])
      .filter((order) => String(order.status || '').toUpperCase() === 'COMPLETED' && !refundedIds.has(String(order.id)))
      .reduce((sum, order) => sum + (order.total || 0), 0);

    // Get recent orders with event details
    const { data: recentOrders, error: recentError } = await supabase
      .from('order_details')
      .select(`
        id,
        total,
        status,
        event_title,
        event_date,
        event_time,
        event_location,
        event_currency
      `)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(5);

    if (recentError) throw recentError;

    const visibleRecentOrders = (recentOrders || []).filter(order => ['COMPLETED', 'CANCELLED'].includes(order.status || ''));

    const { count: orderCount, error: orderCountError } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id);
    if (orderCountError) {
      console.warn('Impossible de compter les commandes', orderCountError.message);
    }

    const credits = await fetchUserCreditBalanceFromSupabase();

    return {
      stats: {
        upcomingEvents: upcomingTickets.length,
        pastTickets: pastTickets.length,
        totalTickets,
        totalSpent,
        orderCount: orderCountError ? 0 : (orderCount || 0),
        credits,
        nextEvent: soonestEvent?.title
          ? {
              id: soonestEvent.id || '',
              title: soonestEvent.title || '',
              date: soonestEvent.date || '',
              time: soonestEvent.time || '',
              location: soonestEvent.location || '',
              city: soonestEvent.city || '',
              image_url: soonestEvent.image_url || '',
              slug: soonestEvent.slug || '',
              ticketCount: sameEvent.length,
              categories: [...new Set(sameEvent.map((ticket) => typeOf(ticket)?.name).filter(Boolean))] as string[],
            }
          : null,
        passes,
      },
      recentOrders: visibleRecentOrders.map(order => ({
        id: order.id,
        eventName: order.event_title,
        total: order.total,
        status: order.status,
        date: order.event_date,
        time: order.event_time,
        location: order.event_location,
        currency: order.event_currency
      })) || []
    };
  }
}

export interface DashboardStats {
  stats: {
    upcomingEvents: number;
    pastTickets: number;
    totalTickets: number;
    totalSpent: number;
    orderCount: number;
    nextEvent: {
      id: string;
      title: string;
      date: string;
      time: string;
      location: string;
      city: string;
      image_url: string;
      slug: string;
      ticketCount: number;
      categories: string[];
    } | null;
    passes: Array<{
      id: string;
      title: string;
      date: string;
      time: string;
      location: string;
      city: string;
      image: string;
      category: string;
      qr: string;
    }>;
    /** From `user_credits` via Supabase; null if table/RLS unavailable */
    credits: { balance: number; currency: string } | null;
  };
  recentOrders: Array<{
    id: string;
    eventName: string;
    total: number;
    status: string;
    date: string;
    time: string;
    location: string;
    currency: string;
  }>;
}

export const userService = new UserService();