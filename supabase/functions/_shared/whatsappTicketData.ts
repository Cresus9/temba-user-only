// deno-lint-ignore-file no-explicit-any
/**
 * Builds what the WhatsApp message needs for one COMPLETED order: the same ticket PDF the
 * email attaches (same builder, same QR payload) plus the short texts for the template.
 * Heavy imports (PDF, fonts) live here so the sender stays easy to test.
 */
import { buildTicketPdf } from "./ticketPdf.ts";
import { cleanVenue, clock, formatWhen, pdfAssets } from "./ticketEmail.ts";

const TZ = "Africa/Ouagadougou";

export type TicketPackage = {
  pdf: Uint8Array;
  filename: string;
  buyerName: string;
  eventTitle: string;
  dateText: string; // "samedi 19 décembre 2026" or "3 dates"
  orderRef: string;
  ticketsPath: string; // URL button suffix
};

/** The placeholder name the checkout stores when a guest gives none. */
function firstName(full?: string | null): string {
  const first = String(full || "").trim().split(/\s+/)[0] || "";
  return /^(invit[eé]|guest)$/i.test(first) ? "" : first;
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

  const typeIds = [...new Set(tickets.map((t: any) => t.ticket_type_id).filter(Boolean))];
  const { data: types } = typeIds.length
    ? await supabase.from("ticket_types").select("id, name, price").in("id", typeIds)
    : { data: [] };
  const typeMap = new Map<string, { name?: string | null; price?: number | string | null }>(
    ((types || []) as any[]).map((row) => [row.id, row]),
  );

  const zone = event.timezone || TZ;
  const when = formatWhen(String(date || ""), time, zone);
  const ticketWhen = (ticket: any) => {
    const row = multiDate ? dateRows.get(ticket.event_date_id) : undefined;
    if (!row) return null;
    const t = row.start_time || event.time;
    const w = formatWhen(String(row.date), t, zone);
    return { sort: `${String(row.date).split("T")[0]} ${clock(t)}`, dateLabel: w.short.split("·")[0].trim(), timeLabel: clock(t) || "—" };
  };
  if (multiDate) {
    tickets.sort((a: any, b: any) =>
      (ticketWhen(a)?.sort || "").localeCompare(ticketWhen(b)?.sort || "") ||
      String(a.ticket_type_id).localeCompare(String(b.ticket_type_id)));
  }

  const pdfTickets = [];
  for (const [index, ticket] of tickets.entries()) {
    const type = typeMap.get(ticket.ticket_type_id);
    const perTicket = ticketWhen(ticket);
    pdfTickets.push({
      id: String(ticket.id),
      name: String(type?.name || "Billet").trim(),
      price: Number(type?.price || 0),
      index: index + 1,
      total: tickets.length,
      ...(perTicket ? { dateLabel: perTicket.dateLabel, timeLabel: perTicket.timeLabel } : {}),
    });
  }

  const orderRef = String(order.id).slice(0, 8).toUpperCase();
  const buyerName = firstName(names.guestName) || firstName(names.profileName);
  const fullName = String(names.guestName || names.profileName || "").trim();
  const venue = cleanVenue(event.venue || event.location, event.city);
  const pdf = await buildTicketPdf({
    eventTitle: event.title,
    dateLabel: when.short.split("·")[0].trim(),
    timeLabel: clock(time) || "—",
    venueLine: venue,
    buyerName: /^(invit[eé]|guest)$/i.test(fullName) ? "" : fullName,
    orderRef,
    tickets: pdfTickets,
  }, await pdfAssets());

  return {
    pdf,
    filename: `Temba-billets-${orderRef}.pdf`,
    buyerName,
    eventTitle: event.title,
    dateText: multiDate ? `${dateRows.size} dates` : when.long.split("·")[0].trim(),
    orderRef,
    ticketsPath: order.user_id ? "profile/my-tickets" : "find-tickets",
  };
}
