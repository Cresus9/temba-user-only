// deno-lint-ignore-file no-explicit-any
/**
 * Ticket confirmation email. Called only after tickets exist.
 * A send failure must not roll back finalization.
 * Idempotency flag: payments.metadata.ticket_email_sent_at (no new column).
 */
import {
  sendResendEmail,
  ticketEmailHtml,
  ticketEmailSubject,
  realEmail,
  type TicketEmailInput,
} from "./email.ts";
import {
  choosePaidTicketChannel,
  readAuthEmail,
  whatsAppHoldsChannel,
  type PaidChannelDecision,
} from "./ticketChannel.ts";
import { buildTicketPdf, qrPng, ticketQrPayload, type PdfAssets } from "./ticketPdf.ts";
import { ticketTimeZone, ticketTimezoneLabel, ticketTimezoneShortName } from "./ticketLocale.ts";

const TZ = "Africa/Ouagadougou";

function cleanVenue(raw?: string | null, city?: string | null) {
  const name = String(raw || "")
    .replace(/\s*\([^)]*(ouaga|bobo|abidjan|dakar)[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const place = name
    .split(" ")
    .map((word, index) => {
      const lower = word.toLocaleLowerCase("fr");
      if (index > 0 && ["de", "du", "des", "la", "le", "les", "et"].includes(lower)) return lower;
      return lower.charAt(0).toLocaleUpperCase("fr") + lower.slice(1);
    })
    .join(" ");
  return [place, city].filter(Boolean).join(" · ");
}

function clock(value?: string | null) {
  const match = String(value || "").match(/(\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : "";
}

export function formatWhen(date: string, time: string | null, zone: string) {
  const day = date.split("T")[0];
  const [y, m, d] = day.split("-").map(Number);
  const anchor = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
  const long = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: zone,
  }).format(anchor);
  const short = new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: zone,
  }).format(anchor).replace(/\./g, "");
  const hm = clock(time);
  return {
    long: hm ? `${long} · ${hm}` : long,
    short: hm ? `${short} · ${hm}` : short,
    subject: short.toLocaleLowerCase("fr"),
  };
}

function formatPaidAt(iso?: string | null, timezone?: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: ticketTimeZone(timezone),
  }).format(date);
  const hm = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: ticketTimeZone(timezone),
  }).format(date);
  return `${day} à ${hm} (${ticketTimezoneShortName(timezone)})`;
}

function methodLabel(raw?: string | null, charge?: { currency?: string | null; minor?: number | null }) {
  const value = String(raw || "").toLowerCase();
  let label = "Mobile Money";
  if (value.includes("card") || value.includes("carte") || value.includes("stripe")) label = "Carte";
  if (charge?.currency && charge.minor != null && label === "Carte") {
    const major = Number(charge.minor) / (String(charge.currency).toUpperCase() === "USD" ? 100 : 1);
    const amount = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(major);
    label += ` · débité ${amount} $`;
  }
  return label;
}

function hidePayment(total: number, method?: string | null) {
  if (Number(total) <= 0) return true;
  const value = String(method || "").toUpperCase();
  return value === "FREE_TICKET" || value === "ADMIN_COMP" || value === "REFERRAL_CREDITS";
}

function maskPhone(phone?: string | null) {
  const digits = String(phone || "").replace(/\D/g, "");
  const local = digits.startsWith("226") ? digits.slice(3) : digits;
  if (local.length < 8) return "";
  return `+226 ${local.slice(0, 2)} •• •• ${local.slice(-2)}`;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function pdfAssets(): Promise<PdfAssets> {
  const fonts = new URL("./fonts/", import.meta.url);
  const read = (name: string) => Deno.readFile(new URL(name, fonts));
  return {
    inter: await read("Inter-Regular.ttf"),
    interSemi: await read("Inter-SemiBold.ttf"),
    interBold: await read("Inter-Bold.ttf"),
    tightBold: await read("InterTight-Bold.ttf"),
    mono: await read("JetBrainsMono-SemiBold.ttf"),
    logo: await Deno.readFile(new URL("./email-assets/temba-logo-white-noR.png", import.meta.url)),
    symbol: await Deno.readFile(new URL("./email-assets/symbol-purple.png", import.meta.url)),
  };
}

export async function sendTicketEmailForPayment(
  supabase: any,
  paymentId: string,
  decision?: PaidChannelDecision,
) {
  const { data: payment, error } = await supabase
    .from("payments")
    .select("id, order_id, payment_method, completed_at, metadata, charge_currency, charge_amount_minor")
    .eq("id", paymentId)
    .maybeSingle();
  if (error || !payment?.order_id) {
    console.warn("[ticket-email] payment unreadable", paymentId, error?.message);
    return;
  }
  const meta = (payment.metadata && typeof payment.metadata === "object") ? { ...payment.metadata } : {};
  if (meta.ticket_email_sent_at) return;

  const { data: order } = await supabase
    .from("orders")
    .select("id, user_id, event_id, event_date_id, total, guest_email, ticket_quantities, status")
    .eq("id", payment.order_id)
    .maybeSingle();
  if (!order?.id || order.status !== "COMPLETED") return;

  // PHASE 2: unit_price_paid is the price stamped when the ticket was issued (presale kept
  // after the promo ends). Falls back to the plain select before the migration.
  let { data: tickets, error: ticketsError } = await supabase
    .from("tickets")
    .select("id, ticket_type_id, event_date_id, unit_price_paid")
    .eq("order_id", order.id);
  if (ticketsError) {
    ({ data: tickets } = await supabase
      .from("tickets")
      .select("id, ticket_type_id, event_date_id")
      .eq("order_id", order.id));
  }
  if (!tickets?.length) return;

  const { data: guest } = await supabase
    .from("guest_orders")
    .select("name, email, phone")
    .eq("order_id", order.id)
    .maybeSingle();
  let profile: { name?: string | null; email?: string | null; phone?: string | null } | null = null;
  if (order.user_id) {
    const { data } = await supabase
      .from("profiles")
      .select("name, email, phone")
      .eq("user_id", order.user_id)
      .maybeSingle();
    profile = data;
  }
  // Reuse the delivery decision when finalize-order already read auth. A second lookup can
  // disagree (admin error returns null) and then both channels no-op.
  let authEmail = decision?.authEmail ?? null;
  if (!decision && order.user_id && !realEmail(profile?.email)) {
    authEmail = await readAuthEmail(supabase, order.user_id);
  }
  const channel = decision?.channel ?? choosePaidTicketChannel({
    hasAccount: Boolean(order.user_id),
    accountEmails: [profile?.email, authEmail],
    guestEmails: [guest?.email, order.guest_email],
  });
  if (channel === "whatsapp") {
    console.log("[ticket-email] skipped, whatsapp channel", order.id);
    return;
  }
  let waHolds = false;
  try {
    const { data: waRow, error: waErr } = await supabase
      .from("whatsapp_messages")
      .select("status")
      .eq("order_id", order.id)
      .maybeSingle();
    if (!waErr) waHolds = whatsAppHoldsChannel(waRow?.status);
  } catch {
    waHolds = false;
  }
  if (waHolds) {
    console.log("[ticket-email] skipped, whatsapp already holds", order.id);
    return;
  }
  const email = order.user_id
    ? realEmail(profile?.email) || realEmail(authEmail)
    : realEmail(guest?.email) || realEmail(order.guest_email);
  if (!email) return;

  const { data: event } = await supabase
    .from("events")
    .select("title, date, time, timezone, currency, venue, location, city, image_url")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!event?.title) return;

  let date = event.date;
  let time = event.time;
  // Multi-date orders (orders.line_allocations): each ticket carries its own date.
  // An order whose tickets all share one date uses it like orders.event_date_id.
  const ticketDateIds = [...new Set(tickets.map((ticket: any) => ticket.event_date_id).filter(Boolean))] as string[];
  const dateRows = new Map<string, { date: string; start_time?: string | null }>();
  if (ticketDateIds.length > 1 || (!order.event_date_id && ticketDateIds.length === 1)) {
    const { data: rows } = await supabase
      .from("event_dates")
      .select("id, date, start_time")
      .in("id", ticketDateIds);
    for (const row of (rows || []) as any[]) if (row?.date) dateRows.set(row.id, row);
  }
  const multiDate = ticketDateIds.length > 1 && dateRows.size === ticketDateIds.length;
  if (!order.event_date_id && ticketDateIds.length === 1 && dateRows.has(ticketDateIds[0])) {
    const only = dateRows.get(ticketDateIds[0])!;
    date = only.date;
    time = only.start_time || time;
  } else if (multiDate) {
    // Header/subject use the first date; every ticket and PDF page shows its own.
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

  const typeIds = [...new Set(tickets.map((ticket: any) => ticket.ticket_type_id).filter(Boolean))];
  const { data: types } = typeIds.length
    ? await supabase.from("ticket_types").select("id, name, price").in("id", typeIds)
    : { data: [] };
  type TicketTypeRow = { id: string; name?: string | null; price?: number | string | null };
  const typeMap = new Map<string, TicketTypeRow>(
    ((types || []) as TicketTypeRow[]).map((row) => [row.id, row]),
  );

  const claimedAt = new Date().toISOString();
  const claimed = { ...meta, ticket_email_sent_at: claimedAt };
  const { data: lock } = await supabase
    .from("payments")
    .update({ metadata: claimed })
    .eq("id", payment.id)
    .filter("metadata->>ticket_email_sent_at", "is", null)
    .select("id");
  if (!lock?.length) return;

  try {
    const zone = event.timezone || TZ;
    const when = formatWhen(String(date || ""), time, zone);
    // Multi-date: per-ticket labels, tickets sorted by date (then type), header "N dates".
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
    const venue = cleanVenue(event.venue || event.location, event.city);
    const attachments = [];
    const emailTickets = [];
    const pdfTickets = [];
    for (const [index, ticket] of tickets.entries()) {
      const type = typeMap.get(ticket.ticket_type_id);
      const name = String(type?.name || "Billet").trim();
      const contentId = `qr-${ticket.id}`;
      const perTicket = ticketWhen(ticket);
      const png = await qrPng(ticketQrPayload(String(ticket.id)));
      attachments.push({
        filename: `${contentId}.png`,
        content: bytesToBase64(png),
        content_id: contentId,
      });
      emailTickets.push({
        id: ticket.id,
        name,
        price: Number(ticket.unit_price_paid ?? type?.price ?? 0),
        number: String(ticket.id).slice(0, 8).toUpperCase(),
        qrSrc: `cid:${contentId}`,
        qrAlt: `QR code du billet ${index + 1} sur ${tickets.length} (${name}) pour ${event.title}`,
        ...(perTicket ? { dateLabel: perTicket.dateLabel, timeLabel: perTicket.timeLabel } : {}),
      });
      pdfTickets.push({
        id: String(ticket.id),
        name,
        price: Number(ticket.unit_price_paid ?? type?.price ?? 0),
        index: index + 1,
        total: tickets.length,
        ...(perTicket ? { dateLabel: perTicket.dateLabel, timeLabel: perTicket.timeLabel } : {}),
      });
    }
    const counts = new Map<string, { name: string; price: number; qty: number; group?: string }>();
    for (const ticket of emailTickets as any[]) {
      // Multi-date: recap grouped by date (tickets are already in date order).
      const group = multiDate && ticket.dateLabel
        ? (ticket.timeLabel && ticket.timeLabel !== "—" ? `${ticket.dateLabel} · ${ticket.timeLabel}` : ticket.dateLabel)
        : undefined;
      const key = `${group ?? ""}|${ticket.name}:${ticket.price}`;
      const row = counts.get(key) || { name: ticket.name, price: ticket.price, qty: 0, group };
      row.qty += 1;
      counts.set(key, row);
    }
    const dateCount = multiDate ? dateRows.size : 1;
    const phone = maskPhone(guest?.phone || profile?.phone || (meta.phone as string));
    const paid = methodLabel(payment.payment_method, {
      currency: payment.charge_currency,
      minor: payment.charge_amount_minor,
    });
    const input: TicketEmailInput = {
      buyerName: guest?.name || profile?.name || "",
      eventTitle: event.title,
      whenLong: multiDate ? `${dateCount} dates · à partir du ${when.long}` : when.long,
      whenShort: multiDate ? `${dateCount} dates` : when.short,
      dateLabel: when.short.split("·")[0].trim(),
      timeLabel: clock(time) || "—",
      subjectDate: multiDate ? `${dateCount} dates` : when.subject,
      timezoneLabel: ticketTimezoneLabel(event.timezone),
      venueLine: venue,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venue)}`,
      posterUrl: event.image_url,
      tickets: emailTickets,
      lines: [...counts.values()].map((row) => ({
        label: `${row.qty} × ${row.name}`,
        amount: row.price * row.qty,
        ...(row.group ? { group: row.group } : {}),
      })),
      total: Number(order.total || 0),
      orderRef: String(order.id).slice(0, 8).toUpperCase(),
      paymentRef: String(payment.id).slice(0, 8).toUpperCase(),
      paidBy: phone ? `${paid} · ${phone}` : paid,
      paidAt: formatPaidAt(payment.completed_at, event.timezone),
      ticketsUrl: order.user_id ? "https://tembas.com/profile/my-tickets" : "https://tembas.com/find-tickets",
      guestHint: !order.user_id,
      hidePayment: hidePayment(Number(order.total || 0), payment.payment_method),
      // Event currency, not payments.charge_currency (card payments on XOF events can be charged in USD).
      currency: event.currency || "XOF",
    };
    const orderRef = String(order.id).slice(0, 8).toUpperCase();
    try {
      const pdf = await buildTicketPdf({
        eventTitle: event.title,
        dateLabel: input.dateLabel,
        timeLabel: input.timeLabel,
        venueLine: venue,
        buyerName: input.buyerName,
        currency: input.currency,
        orderRef,
        tickets: pdfTickets,
      }, await pdfAssets());
      attachments.push({
        filename: `Temba-billets-${orderRef}.pdf`,
        content: bytesToBase64(pdf),
      });
    } catch (pdfErr) {
      console.error("[ticket-email] PDF skipped:", pdfErr);
    }
    await sendResendEmail({
      to: email,
      subject: ticketEmailSubject({ eventTitle: event.title, subjectDate: input.subjectDate }),
      html: ticketEmailHtml(input),
      attachments,
    });
  } catch (err) {
    console.error("[ticket-email] send failed, finalization kept:", err);
    const rolled = { ...meta };
    delete rolled.ticket_email_sent_at;
    await supabase.from("payments").update({ metadata: rolled }).eq("id", payment.id);
  }
}
