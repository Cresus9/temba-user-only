// deno-lint-ignore-file no-explicit-any
/**
 * claim-free-ticket
 *
 * Public (no account) claim of a free ticket for an event whose ticket type has a free quota
 * (ticket_types.free_allocation > 0). Two actions:
 *   { action: "status", slug }                          -> event card + remaining free tickets
 *   { action: "claim",  slug, name, phone?, email? }    -> creates the guest order + ticket
 *
 * All writes happen in the SQL function public.claim_free_ticket (one transaction, row lock,
 * one claim per phone/e-mail, hard cap). This function validates input, rate-limits, calls it
 * and e-mails the QR when an e-mail was given. When a phone was given, the order is marked
 * whatsapp_opt_in and the ticket is also sent on WhatsApp through the same sender as paid orders
 * (_shared/whatsappTickets.ts: same template, kill switch, one message per order). Business outcomes are returned with HTTP 200
 * and a "status" field so the web page can show a clear state.
 *
 * Deploy only with Thierry's approval (never via deploy:functions:paris).
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  sendResendEmail,
  ticketEmailHtml,
  ticketEmailSubject,
  type TicketEmailInput,
} from "../_shared/email.ts";
import { qrPng, ticketQrPayload } from "../_shared/ticketPdf.ts";
import { redisIncrWithTtl } from "../_shared/upstash.ts";
import { validateClaim } from "../_shared/freeTicketClaim.ts";
import { ticketTimezoneLabel } from "../_shared/ticketLocale.ts";
import { runWhatsAppTicketsForOrder } from "../_shared/whatsappTickets.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-application-name",
};

const TZ = "Africa/Ouagadougou";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function clientIp(req: Request): string {
  const forwarded = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0].trim() || "unknown";
}

async function limited(key: string, max: number, ttlSeconds: number): Promise<boolean> {
  const count = await redisIncrWithTtl(key, ttlSeconds);
  return count !== null && count > max; // fails open when Redis is unavailable
}

/** Calendar day (YYYY-MM-DD) in Ouagadougou, as a string. No Date parsing of date-only values. */
function todayInZone(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function clock(value?: string | null) {
  const match = String(value || "").match(/(\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : "";
}

function formatWhen(date: string, time: string | null, zone: string) {
  const [y, m, d] = String(date).split("T")[0].split("-").map(Number);
  const anchor = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
  const long = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: zone }).format(anchor);
  const short = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: zone }).format(anchor).replace(/\./g, "");
  const hm = clock(time);
  return {
    long: hm ? `${long} · ${hm}` : long,
    short: hm ? `${short} · ${hm}` : short,
    subject: short.toLocaleLowerCase("fr"),
  };
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function loadEventAndTier(supabase: any, slug: string) {
  const { data: event } = await supabase
    .from("events")
    .select("id, slug, title, date, time, timezone, currency, venue, location, city, image_url, status")
    .eq("slug", slug)
    .eq("status", "PUBLISHED")
    .maybeSingle();
  if (!event) return { event: null, tier: null as any };

  const { data: tiers } = await supabase
    .from("ticket_types")
    .select("id, name, price, free_allocation, available")
    .eq("event_id", event.id)
    .gt("free_allocation", 0)
    .order("price", { ascending: true })
    .limit(1);
  return { event, tier: tiers?.[0] ?? null };
}

/** Free tickets issued + organizer reservations still waiting for the person's signup (same rule as the SQL function). */
async function freeUsed(supabase: any, tierId: string): Promise<number> {
  const { count } = await supabase
    .from("tickets")
    .select("id", { count: "exact", head: true })
    .eq("ticket_type_id", tierId)
    .eq("is_free_ticket", true);
  const { count: pending } = await supabase
    .from("pending_free_ticket_reservations")
    .select("id", { count: "exact", head: true })
    .eq("ticket_type_id", tierId)
    .eq("status", "PENDING");
  return (count ?? 0) + (pending ?? 0);
}

function eventCard(event: any, tier: any) {
  return {
    slug: event.slug,
    title: event.title,
    date: event.date,
    time: event.time,
    venue: event.venue,
    location: event.location,
    city: event.city,
    image_url: event.image_url,
    ticketName: tier?.name ?? null,
  };
}

async function sendTicketEmail(opts: {
  event: any;
  tier: any;
  name: string;
  email: string;
  ticketId: string;
  orderId: string;
  token: string;
}) {
  const { event, tier } = opts;
  const zone = event.timezone || TZ;
  const when = formatWhen(String(event.date || ""), event.time, zone);
  const venue = [event.venue, event.city].filter(Boolean).join(" · ") || String(event.location || "");
  const contentId = `qr-${opts.ticketId}`;
  const png = await qrPng(ticketQrPayload(opts.ticketId));
  const orderRef = opts.orderId.slice(0, 8).toUpperCase();
  const input: TicketEmailInput = {
    buyerName: opts.name,
    eventTitle: event.title,
    whenLong: when.long,
    whenShort: when.short,
    dateLabel: when.short.split("·")[0].trim(),
    timeLabel: clock(event.time) || "—",
    subjectDate: when.subject,
    timezoneLabel: ticketTimezoneLabel(event.timezone),
    currency: event.currency || "XOF",
    venueLine: venue,
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venue)}`,
    posterUrl: event.image_url,
    tickets: [{
      id: opts.ticketId,
      name: String(tier.name || "Billet").trim(),
      price: 0,
      number: opts.ticketId.slice(0, 8).toUpperCase(),
      qrSrc: `cid:${contentId}`,
      qrAlt: `QR code de votre billet offert pour ${event.title}`,
    }],
    lines: [],
    total: 0,
    orderRef,
    paymentRef: null,
    paidBy: null,
    paidAt: null,
    ticketsUrl: `https://tembas.com/guest/tickets/${opts.token}`,
    guestHint: true,
    hidePayment: true,
  };
  // The shared template headlines paid orders with « Paiement confirmé ». Free claims say « Billet offert ».
  const html = ticketEmailHtml(input).replace("Paiement confirmé", "Billet offert");
  await sendResendEmail({
    to: opts.email,
    subject: ticketEmailSubject({ eventTitle: event.title, subjectDate: when.subject }),
    html,
    attachments: [{ filename: `${contentId}.png`, content: bytesToBase64(png), content_id: contentId }],
  });
}

/**
 * Free claim made with a phone number: record the WhatsApp opt-in on the new order, then send the ticket
 * on WhatsApp exactly like a paid order. Never throws: the ticket is already issued and shown on screen.
 * E-mail-only claims are left untouched (no opt-in, no WhatsApp).
 */
async function sendClaimOnWhatsApp(supabase: any, orderId: string, phone: string): Promise<void> {
  try {
    const e164 = normalizeE164(phone);
    if (!e164) return;
    const { error } = await supabase
      .from("orders")
      .update({ whatsapp_opt_in: true, whatsapp_phone: e164 })
      .eq("id", orderId);
    if (error) {
      console.error("[claim-free-ticket] whatsapp opt-in not recorded (ticket kept):", error.message);
      return;
    }
    await runWhatsAppTicketsForOrder(supabase, orderId);
  } catch (err) {
    console.error("[claim-free-ticket] whatsapp failed (ticket kept):", err);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ status: "error", error: "Méthode non autorisée" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "status");
    const slug = String(body.slug || "").trim().slice(0, 200);
    if (!slug) return json({ status: "invalid", error: "Événement requis" }, 400);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const ip = clientIp(req);

    if (action === "status") {
      if (await limited(`fclaim:status:${ip}`, 120, 60)) return json({ status: "rate_limited" });
      const { event, tier } = await loadEventAndTier(supabase, slug);
      if (!event) return json({ status: "not_found" });
      const card = eventCard(event, tier);
      const past = String(event.date || "").split("T")[0] < todayInZone();
      if (!tier || past) return json({ status: "closed", event: card });
      const used = await freeUsed(supabase, tier.id);
      const remaining = Math.max(0, Number(tier.free_allocation) - used);
      return json({
        status: remaining > 0 && Number(tier.available) > 0 ? "open" : "exhausted",
        remaining,
        total: Number(tier.free_allocation),
        event: card,
      });
    }

    if (action !== "claim") return json({ status: "invalid", error: "Action inconnue" }, 400);

    // Honeypot: real people never fill the hidden "website" field. Pretend success shape without issuing anything.
    if (String(body.website || "").trim()) return json({ status: "closed" });

    const claim = validateClaim({ name: body.name, phone: body.phone, email: body.email });
    if (!claim.ok) return json({ status: "invalid", fieldErrors: claim.fieldErrors });
    const { name, phone, email } = claim;

    // Rate limits (Upstash, fail-open): per IP and per identifier.
    const identifier = email || phone!;
    if (
      (await limited(`fclaim:ip10m:${ip}`, 6, 600)) ||
      (await limited(`fclaim:ipday:${ip}`, 20, 86400)) ||
      (await limited(`fclaim:id:${slug}:${identifier}`, 5, 3600))
    ) {
      return json({ status: "rate_limited" });
    }

    const { event, tier } = await loadEventAndTier(supabase, slug);
    if (!event) return json({ status: "not_found" });
    if (!tier || String(event.date || "").split("T")[0] < todayInZone()) return json({ status: "closed" });

    const { data, error } = await supabase.rpc("claim_free_ticket", {
      p_event_id: event.id,
      p_ticket_type_id: tier.id,
      p_name: name,
      p_phone: phone,
      p_email: email,
    });
    if (error) {
      console.error("[claim-free-ticket] rpc failed:", error.message);
      return json({ status: "error", error: "Impossible de créer votre billet pour le moment. Réessayez dans un instant." }, 500);
    }
    if (!data || data.status !== "created") return json({ status: data?.status || "error", remaining: data?.remaining });

    let emailSent = false;
    if (email) {
      try {
        await sendTicketEmail({
          event,
          tier,
          name,
          email,
          ticketId: data.ticket_id,
          orderId: data.order_id,
          token: data.token,
        });
        emailSent = true;
      } catch (err) {
        console.error("[claim-free-ticket] email failed (ticket kept):", err);
      }
    }

    // Phone claim: WhatsApp ticket message, same sender as paid orders. Awaited only when the runtime
    // has no waitUntil; failures never change the claim result.
    if (phone) await sendClaimOnWhatsApp(supabase, data.order_id, phone);

    return json({
      status: "created",
      ticketId: data.ticket_id,
      orderId: data.order_id,
      token: data.token,
      remaining: data.remaining,
      emailSent,
      holder: name,
      event: eventCard(event, tier),
    });
  } catch (err) {
    console.error("[claim-free-ticket]", err);
    return json({ status: "error", error: "Une erreur est survenue. Réessayez." }, 500);
  }
});
