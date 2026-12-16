// deno-lint-ignore-file no-explicit-any
/**
 * Core of send-whatsapp-promo, with every outside call injected so it is unit-tested.
 *
 * Audience: whatsapp_marketing_contacts opted in, not opted out, country = event country,
 * and no promo row yet for this event (campaign "event:<id>"), except a retry of a failed one.
 * Kill switch: exactly like the ticket sender (WHATSAPP_SEND_ENABLED / WHATSAPP_TEST_ALLOWLIST).
 * dry_run (default) sends and writes nothing.
 */
import { gateAllows, type SendGate, WhatsAppApiError } from "../_shared/whatsappCloud.ts";
import { buildPromoTemplateBody, META_MARKETING_STOPPED, type PromoVars, promoVarsForEvent, SITE_ORIGIN } from "../_shared/whatsappPromo.ts";
import { maskE164, normalizeE164, toWaId } from "../_shared/whatsappPhone.ts";

export const MAX_LIMIT = 300; // per call; call again to continue (already-sent numbers are skipped)
export const MIN_INTERVAL_MS = 60; // <= ~16 messages per second
export const STALE_QUEUED_MS = 10 * 60 * 1000; // a claim left "queued" this long (function died mid-send) can be retried
const PAGE = 1000;

/** Reads every row of a query, PAGE rows at a time (PostgREST caps one response). */
async function readAll(build: () => any): Promise<{ rows: any[]; error: unknown }> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) return { rows, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return { rows, error: null };
  }
}

/** test_phone: restrict the run to that one number (it must still be an opted-in contact). */
export type PromoInput = { event_id?: unknown; dry_run?: unknown; limit?: unknown; test_phone?: unknown };

export type PromoDeps = {
  db: any; // service-role supabase client
  gate: SendGate;
  templateName: string;
  templateStatus: () => Promise<string>; // "APPROVED" | "PENDING" | ...
  send: (body: unknown) => Promise<string>; // returns wamid, throws WhatsAppApiError
  sleep?: (ms: number) => Promise<void>;
  nowMs?: number; // for tests
  today?: string; // YYYY-MM-DD, for tests
};

export type PromoResult = { status: number; body: Record<string, unknown> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function todayInOuaga(): string {
  // Africa/Ouagadougou is UTC+0 all year.
  return new Date().toISOString().slice(0, 10);
}

export async function runPromo(input: PromoInput, deps: PromoDeps): Promise<PromoResult> {
  const eventId = String(input.event_id ?? "").trim();
  if (!UUID_RE.test(eventId)) return { status: 400, body: { error: "event_id (uuid) is required" } };
  const dryRun = input.dry_run !== false; // only an explicit false sends
  const testPhone = input.test_phone == null || input.test_phone === "" ? null : normalizeE164(input.test_phone);
  if (input.test_phone != null && input.test_phone !== "" && !testPhone) return { status: 400, body: { error: "test_phone is not a valid number" } };
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(input.limit ?? MAX_LIMIT)) || MAX_LIMIT));

  const { data: event, error: evErr } = await deps.db
    .from("events")
    .select("id, slug, title, city, location, date, status, country_code")
    .eq("id", eventId)
    .maybeSingle();
  if (evErr) return { status: 500, body: { error: "event read failed" } };
  if (!event) return { status: 404, body: { error: "event not found" } };
  if (String(event.status).toUpperCase() !== "PUBLISHED") return { status: 409, body: { error: "event is not published", event_status: event.status } };
  if (!event.date || String(event.date).slice(0, 10) < (deps.today ?? todayInOuaga())) {
    return { status: 409, body: { error: "event date is past" } };
  }
  const country = String(event.country_code || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return { status: 409, body: { error: "event has no country_code" } };

  let vars: PromoVars;
  try {
    vars = promoVarsForEvent(event);
  } catch (err) {
    return { status: 409, body: { error: err instanceof Error ? err.message : "bad event" } };
  }
  const campaign = "event:" + event.id;
  const buttonUrl = SITE_ORIGIN + "/" + vars.buttonPath;
  const templateStatus = await deps.templateStatus().catch(() => "UNKNOWN");

  // Audience: opted in, not opted out, same country (all of it, paged).
  const { rows: contacts, error: cErr } = await readAll(() =>
    deps.db
      .from("whatsapp_marketing_contacts")
      .select("id, phone")
      .eq("country", country)
      .is("opted_out_at", null)
      .not("opted_in_at", "is", null)
      .order("opted_in_at", { ascending: true })
      .order("id", { ascending: true })
  );
  if (cErr) return { status: 500, body: { error: "audience read failed" } };
  const { rows: already, error: aErr } = await readAll(() =>
    deps.db
      .from("whatsapp_messages")
      .select("phone, status, updated_at")
      .eq("kind", "promo")
      .eq("campaign", campaign)
      .order("phone", { ascending: true })
  );
  if (aErr) return { status: 500, body: { error: "log read failed" } };
  const nowMs = deps.nowMs ?? Date.now();
  const retryable = (r: any) =>
    r.status === "failed" || (r.status === "queued" && nowMs - Date.parse(r.updated_at || "") > STALE_QUEUED_MS);
  const done = new Set(already.filter((r) => !retryable(r)).map((r) => r.phone));
  const retryRows = new Map(already.filter(retryable).map((r) => [r.phone, r]));
  const pending = contacts.filter((c) => !done.has(c.phone) && (!testPhone || c.phone === testPhone));
  const allowed = pending.filter((c) => gateAllows(deps.gate, c.phone));
  const batch = allowed.slice(0, limit);

  const summary = {
    event: { id: event.id, title: event.title, slug: event.slug, city: event.city, date: event.date, country },
    template: { name: deps.templateName, status: templateStatus },
    variables: { "1": vars.eventTitle, "2": vars.city, "3": vars.dateText },
    button_param: vars.buttonPath,
    button_url: buttonUrl,
    send_gate: { enabled: deps.gate.enabled, allowlist_size: deps.gate.allowlist.length },
    test_phone: testPhone ? maskE164(testPhone) : null,
    audience: {
      opted_in_country: contacts.length,
      already_sent: done.size,
      pending: pending.length,
      blocked_by_send_gate: pending.length - allowed.length,
      this_batch: batch.length,
      remaining_after_batch: allowed.length - batch.length,
    },
  };

  if (dryRun) {
    return { status: 200, body: { dry_run: true, ...summary, sample_recipients: batch.slice(0, 5).map((c) => maskE164(c.phone)) } };
  }
  if (templateStatus !== "APPROVED") {
    return { status: 409, body: { error: "template is not APPROVED", ...summary } };
  }

  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let sent = 0, failed = 0, skipped = 0, optedOut = 0;
  const errors: string[] = [];
  let last = 0;
  for (const c of batch) {
    // Claim: the unique (campaign, phone) index makes a parallel or repeated call a no-op.
    let claimed = false;
    const prev = retryRows.get(c.phone);
    if (prev) {
      // Only the row exactly as we read it (same status and updated_at): a parallel run cannot claim it too.
      const { data } = await deps.db
        .from("whatsapp_messages")
        .update({ status: "queued", error: null, failed_at: null, contact_id: c.id, updated_at: new Date().toISOString() })
        .eq("kind", "promo").eq("campaign", campaign).eq("phone", c.phone)
        .eq("status", prev.status).eq("updated_at", prev.updated_at)
        .select("id");
      claimed = Array.isArray(data) && data.length > 0;
    } else {
      const { error } = await deps.db.from("whatsapp_messages").insert({
        kind: "promo", campaign, event_id: event.id, contact_id: c.id, phone: c.phone,
        template_name: deps.templateName, status: "queued",
      });
      claimed = !error;
    }
    if (!claimed) { skipped++; continue; }

    const wait = last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const now = () => new Date().toISOString();
    try {
      const wamid = await deps.send(buildPromoTemplateBody(toWaId(c.phone), vars, deps.templateName));
      await deps.db.from("whatsapp_messages")
        .update({ wa_message_id: wamid, status: "accepted", sent_at: now(), updated_at: now(), error: null })
        .eq("kind", "promo").eq("campaign", campaign).eq("phone", c.phone);
      sent++;
    } catch (err) {
      failed++;
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (errors.length < 5) errors.push(maskE164(c.phone) + ": " + message);
      await deps.db.from("whatsapp_messages")
        .update({ status: "failed", error: message, failed_at: now(), updated_at: now() })
        .eq("kind", "promo").eq("campaign", campaign).eq("phone", c.phone);
      if (err instanceof WhatsAppApiError && err.metaCode === META_MARKETING_STOPPED) {
        optedOut++;
        await deps.db.from("whatsapp_marketing_contacts")
          .update({ opted_out_at: now(), opt_out_reason: "meta_131050", updated_at: now() })
          .eq("id", c.id).is("opted_out_at", null);
      }
    }
  }
  return { status: 200, body: { dry_run: false, ...summary, result: { sent, failed, skipped, opted_out: optedOut, errors } } };
}
