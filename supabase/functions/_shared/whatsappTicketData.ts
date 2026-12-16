// deno-lint-ignore-file no-explicit-any
/**
 * Builds what the WhatsApp message needs for one COMPLETED order: the short texts of the approved
 * template and the per-order ticket link (https://tembas.com/t/<token>) for the « Voir mes billets »
 * button. The approved template has a text header, so no PDF is built or uploaded: the link page shows
 * every ticket with the same QR the door scanner reads.
 */
import { formatWhen } from "./ticketEmail.ts";
import { getOrCreateTicketLink } from "./ticketLinks.ts";

const TZ = "Africa/Ouagadougou";

export type TicketPackage = {
  buyerName: string;
  eventTitle: string;
  dateText: string; // "samedi 19 décembre 2026" or "3 dates"
  orderRef: string;
  ticketsPath: string; // URL button suffix: "t/<token>", or the old fallback if the link cannot be made
};

/** "t/<token>" for the order, or today's suffix when the link table is unavailable (never throws). */
export async function ticketsPathFor(
  supabase: any,
  order: { id: string; user_id?: string | null },
  getLink: (supabase: any, orderId: string) => Promise<string | null> = getOrCreateTicketLink,
): Promise<string> {
  const token = await getLink(supabase, order.id).catch(() => null);
  if (token) return "t/" + token;
  return order.user_id ? "profile/my-tickets" : "find-tickets";
}

/** Placeholder names stored when a guest gives none ("Invité", "Invité Zone 1", "Unknown"). */
function firstName(full?: string | null): string {
  const first = String(full || "").trim().split(/\s+/)[0] || "";
  return /^(invit[eé]|guest|unknown)$/i.test(first) ? "" : first;
}

export async function loadTicketPackage(
  supabase: any,
  order: { id: string; user_id?: string | null; event_id: string; event_date_id?: string | null },
  names: { guestName?: string | null; profileName?: string | null },
): Promise<TicketPackage | null> {
  const { data: tickets } = await supabase
    .from("tickets")
    .select("id, ticket_type_id, event_date_id")
    .eq("order_id", order.id);
  if (!tickets?.length) return null;

  const { data: event } = await supabase
    .from("events")
    .select("title, date, time, timezone, venue, location, city")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!event?.title) return null;

  let date = event.date;
  let time = event.time;
  // Same date rules as the ticket email (single date, order date, or one date per ticket).
  const ticketDateIds = [...new Set(tickets.map((t: any) => t.event_date_id).filter(Boolean))] as string[];
  const dateRows = new Map<string, { date: string; start_time?: string | null }>();
  if (ticketDateIds.length > 1 || (!order.event_date_id && ticketDateIds.length === 1)) {
    const { data: rows } = await supabase.from("event_dates").select("id, date, start_time").in("id", ticketDateIds);
    for (const row of (rows || []) as any[]) if (row?.date) dateRows.set(row.id, row);
  }
  const multiDate = ticketDateIds.length > 1 && dateRows.size === ticketDateIds.length;
  if (!order.event_date_id && ticketDateIds.length === 1 && dateRows.has(ticketDateIds[0])) {
    const only = dateRows.get(ticketDateIds[0])!;
    date = only.date;
    time = only.start_time || time;
  } else if (multiDate) {
    const first = [...dateRows.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
    date = first.date;
    time = first.start_time || time;
  } else if (order.event_date_id) {
    const { data: eventDate } = await supabase
      .from("event_dates")
      .select("date, start_time")
      .eq("id", order.event_date_id)
      .maybeSingle();
    if (eventDate?.date) {
      date = eventDate.date;
      time = eventDate.start_time || time;
    }
  }

  const zone = event.timezone || TZ;
  const when = formatWhen(String(date || ""), time, zone);
  const orderRef = String(order.id).slice(0, 8).toUpperCase();
  const buyerName = firstName(names.guestName) || firstName(names.profileName);

  return {
    buyerName,
    eventTitle: event.title,
    dateText: multiDate ? `${dateRows.size} dates` : when.long.split("·")[0].trim(),
    orderRef,
    ticketsPath: await ticketsPathFor(supabase, order),
  };
}
