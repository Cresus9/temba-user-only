// Abandoned-checkout reminder: pure logic (no I/O, no Deno APIs) so it is unit-tested with node:test.
// Used by supabase/functions/send-checkout-reminders. NOT deployed until Thierry approves.

export const SITE = "https://tembas.com";
export const FUNCTION_URL = "https://wlyncuwbzhzjafmqozcm.supabase.co/functions/v1/send-checkout-reminders";
export const SUPPORT_EMAIL = "support@tembas.com";
export const SUPPORT_PHONE = "+226 74 75 08 15";
export const LOGO_URL =
  "https://wlyncuwbzhzjafmqozcm.supabase.co/storage/v1/object/public/event-images/email-assets/v1/temba-logo-white-noR.png";
export const TIME_ZONE = "Africa/Ouagadougou";

/** Row returned by the SQL function public.checkout_reminder_candidates(). */
export type Candidate = {
  order_id: string;
  user_id: string | null;
  event_id: string;
  created_at: string; // ISO timestamp
  status: string;
  total: number | string;
  email: string | null; // real address only (never *@temba.temp)
  event_title: string | null;
  event_slug: string | null;
  event_image?: string | null;
  event_day: string | null; // YYYY-MM-DD (kept as a string, never parsed with new Date)
  event_venue: string | null;
  event_city: string | null;
  has_push_token: boolean;
  covered_by_app_pipeline: boolean; // the in-app push pipeline already handles this checkout
  push_allowed?: boolean; // notification preference "push" (missing = not allowed)
};

export type ReminderConfig = {
  emailEnabled: boolean;
  pushEnabled: boolean;
  dryRun: boolean;
  minMinutes: number;
  maxMinutes: number;
  maxPerRun: number;
};

export const DEFAULT_CONFIG: ReminderConfig = {
  emailEnabled: false,
  pushEnabled: false,
  dryRun: true,
  minMinutes: 30,
  maxMinutes: 90,
  maxPerRun: 50,
};

function asBool(v: unknown, fallback: boolean): boolean {
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  return fallback;
}
function asInt(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/** Reads notification_settings rows. Anything missing or malformed stays OFF + dry-run. */
export function parseConfig(rows: { key: string; value: unknown }[]): ReminderConfig {
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const min = asInt(m.get("checkout_reminder_min_minutes"), DEFAULT_CONFIG.minMinutes, 15, 240);
  const max = asInt(m.get("checkout_reminder_max_minutes"), DEFAULT_CONFIG.maxMinutes, 30, 720);
  return {
    emailEnabled: asBool(m.get("checkout_reminder_email_enabled"), false),
    pushEnabled: asBool(m.get("checkout_reminder_push_enabled"), false),
    dryRun: asBool(m.get("checkout_reminder_dry_run"), true),
    minMinutes: min,
    maxMinutes: Math.max(max, min + 15),
    maxPerRun: asInt(m.get("checkout_reminder_max_per_run"), DEFAULT_CONFIG.maxPerRun, 1, 200),
  };
}

export type Channel = "email" | "push" | "whatsapp"; // whatsapp: hook only, never sent (no dedicated number yet)

export type Planned = {
  order_id: string;
  user_id: string | null;
  event_id: string;
  channel: Channel;
  to: string | null; // email address for the email channel
  buyerKey: string;
  candidate: Candidate;
};
export type Skipped = { order_id: string; reason: string };

export function buyerKey(c: Pick<Candidate, "user_id" | "email">): string {
  return c.user_id ? "u:" + c.user_id : "e:" + (c.email || "").trim().toLowerCase();
}

/**
 * Every identity a checkout is known by: the account (u:) and the address (e:). The same person checking out
 * once signed in and once as a guest shares the address, so both keys are tracked and either match counts.
 */
export function buyerKeys(c: Pick<Candidate, "user_id" | "email">): string[] {
  const keys: string[] = [];
  if (c.user_id) keys.push("u:" + c.user_id);
  const e = (c.email || "").trim().toLowerCase();
  if (e) keys.push("e:" + e);
  return keys;
}

/** Local hour (0-23) in Ouagadougou for the given instant. */
export function localHour(now: Date, tz = TIME_ZONE): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}

/** Push is never sent between 22:00 and 07:00 local time (same default as the notification worker). */
export function isQuietHour(hour: number): boolean {
  return hour >= 22 || hour < 7;
}

/**
 * Final selection. SQL already filtered by event/stock/opt-out/log; this re-checks the age window,
 * collapses duplicates per buyer, picks ONE channel per reminder and applies the per-run cap.
 */
export function planReminders(candidates: Candidate[], cfg: ReminderConfig, now: Date): { send: Planned[]; skipped: Skipped[] } {
  const send: Planned[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  const hour = localHour(now);
  // newest order first, so a buyer who retried is reminded about the latest attempt only
  const ordered = [...candidates].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const c of ordered) {
    const ageMin = (now.getTime() - Date.parse(c.created_at)) / 60000;
    if (!Number.isFinite(ageMin) || ageMin < cfg.minMinutes || ageMin >= cfg.maxMinutes) {
      skipped.push({ order_id: c.order_id, reason: "outside_age_window" });
      continue;
    }
    const keys = buyerKeys(c);
    if (c.covered_by_app_pipeline) {
      // The app pipeline reminds this buyer about this newer checkout: reserve the buyer so an older,
      // uncovered checkout of the same buyer is not reminded by us as well.
      for (const k of keys) seen.add(k);
      skipped.push({ order_id: c.order_id, reason: "handled_by_app_push_pipeline" });
      continue;
    }
    const key = buyerKey(c);
    if (keys.some((k) => seen.has(k))) {
      skipped.push({ order_id: c.order_id, reason: "buyer_already_planned_this_run" });
      continue;
    }
    let channel: Channel | null = null;
    if (cfg.pushEnabled && c.user_id && c.has_push_token && c.push_allowed === true && !isQuietHour(hour)) channel = "push";
    else if (cfg.emailEnabled && c.email) channel = "email";
    if (!channel) {
      skipped.push({ order_id: c.order_id, reason: c.email || c.has_push_token ? "channel_disabled_or_quiet_hours" : "no_contact" });
      continue;
    }
    if (send.length >= cfg.maxPerRun) {
      skipped.push({ order_id: c.order_id, reason: "per_run_cap" });
      continue;
    }
    for (const k of keys) seen.add(k);
    send.push({ order_id: c.order_id, user_id: c.user_id, event_id: c.event_id, channel, to: channel === "email" ? c.email!.trim().toLowerCase() : null, buyerKey: key, candidate: c });
  }
  return { send, skipped };
}

// ---------- links ----------

export function eventPath(c: Pick<Candidate, "event_slug" | "event_id">): string {
  return "/e/" + (c.event_slug && c.event_slug.trim() ? c.event_slug.trim() : c.event_id);
}

export function reminderUrl(c: Pick<Candidate, "event_slug" | "event_id">, medium: "email" | "push"): string {
  const q = new URLSearchParams({ utm_source: "reminder", utm_medium: medium, utm_campaign: "abandoned_checkout" });
  return SITE + eventPath(c) + "?" + q.toString();
}

// ---------- unsubscribe (HMAC, no extra table lookup needed to verify) ----------

const enc = new TextEncoder();
function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function b64urlEncode(s: string): string {
  const bytes = enc.encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64urlDecode(s: string): string {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}
export async function unsubSignature(email: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode("checkout-reminder-unsub:" + email.trim().toLowerCase()));
  return toHex(sig).slice(0, 32);
}
export async function verifyUnsub(email: string, sig: string, secret: string): Promise<boolean> {
  if (!email || !sig || !secret) return false;
  const expected = await unsubSignature(email, secret);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
export async function unsubscribeLinks(email: string, secret: string) {
  const e = b64urlEncode(email.trim().toLowerCase());
  const s = await unsubSignature(email, secret);
  return {
    page: SITE + "/rappels/desabonnement?e=" + e + "&s=" + s, // human page (button)
    oneClick: FUNCTION_URL + "?action=unsubscribe&e=" + e + "&s=" + s, // List-Unsubscribe header (RFC 8058)
  };
}

// ---------- copy ----------

export function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** "samedi 19 décembre 2026" from a YYYY-MM-DD string, without ever calling new Date("YYYY-MM-DD"). */
export function formatEventDay(day: string | null): string {
  if (!day) return "";
  const [y, m, d] = String(day).split("T")[0].split("-").map(Number);
  if (!y || !m || !d) return "";
  const anchor = new Date(Date.UTC(y, m - 1, d, 12));
  return new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(anchor);
}

function eventTitle(c: Candidate): string {
  return (c.event_title || "").trim() || "votre événement";
}
function eventWhere(c: Candidate): string {
  return [c.event_venue, c.event_city].map((s) => (s || "").trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", ");
}

export const EMAIL_CTA = "Finaliser mon achat";

export function emailSubject(c: Candidate): string {
  return "Votre panier vous attend · " + eventTitle(c);
}

export function emailText(c: Candidate, url: string, unsubPage: string): string {
  const when = formatEventDay(c.event_day);
  const where = eventWhere(c);
  return [
    "Votre panier vous attend",
    "",
    "Vous avez commencé à réserver vos billets pour « " + eventTitle(c) + " ».",
    [when, where].filter(Boolean).join(" · "),
    "Vos places ne sont plus mises de côté, mais il en reste : vous pouvez finaliser votre achat quand vous voulez.",
    "",
    EMAIL_CTA + " : " + url,
    "",
    "Une question ? " + SUPPORT_EMAIL + " · " + SUPPORT_PHONE,
    "Vous recevez ce message une seule fois, car vous avez commencé un achat sur Temba avec cette adresse.",
    "Ne plus recevoir ces rappels : " + unsubPage,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

export function emailHtml(c: Candidate, url: string, unsubPage: string): string {
  const title = escapeHtml(eventTitle(c));
  const when = escapeHtml(formatEventDay(c.event_day));
  const where = escapeHtml(eventWhere(c));
  const meta = [when, where].filter(Boolean).join(" · ");
  const F = "Inter,Helvetica,Arial,sans-serif";
  return '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#FAF7F2;">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">Vos billets pour ' + title + ' vous attendent.</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAF7F2;"><tr><td align="center" style="padding:32px 12px;">' +
    '<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;"><tr>' +
    '<td style="background:#FFFFFF;border:1px solid #E6E1D8;border-radius:20px;padding:28px 32px;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="background:#3D3FE2;border-radius:14px;padding:18px 20px;">' +
    '<img src="' + LOGO_URL + '" height="26" alt="Temba" style="display:block;height:26px;width:auto;border:0;"></td></tr></table>' +
    '<h1 style="margin:24px 0 10px;font-family:' + F + ';font-size:24px;line-height:1.25;letter-spacing:-0.02em;font-weight:700;color:#14172A;">Votre panier vous attend</h1>' +
    '<p style="margin:0 0 6px;font-family:' + F + ';font-size:15px;line-height:1.6;color:#4A4F63;">Vous avez commencé à réserver vos billets pour <strong style="color:#14172A;">« ' + title + ' »</strong>.</p>' +
    (meta ? '<p style="margin:0 0 14px;font-family:' + F + ';font-size:14px;line-height:1.5;color:#6B7288;">' + meta + '</p>' : '') +
    '<p style="margin:0 0 24px;font-family:' + F + ';font-size:15px;line-height:1.6;color:#4A4F63;">Vos places ne sont plus mises de côté, mais il en reste : vous pouvez finaliser votre achat quand vous voulez.</p>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:#3D3FE2;border-radius:12px;">' +
    '<a href="' + escapeHtml(url) + '" style="display:block;padding:14px 20px;font-family:' + F + ';font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;">' + EMAIL_CTA + '</a></td></tr></table>' +
    '<p style="margin:20px 0 0;font-family:' + F + ';font-size:12px;line-height:1.55;color:#6B7288;">Une question ? ' + SUPPORT_EMAIL + ' · ' + SUPPORT_PHONE + '</p>' +
    '</td></tr><tr><td style="padding:20px 8px 0;font-family:' + F + ';text-align:center;">' +
    '<p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#6B7288;">Temba · EZSTAY LLC · Ouagadougou</p>' +
    '<p style="margin:0;font-size:11px;line-height:1.6;color:#6B7288;">Vous recevez ce message une seule fois, car vous avez commencé un achat sur Temba avec cette adresse.<br>' +
    '<a href="' + escapeHtml(unsubPage) + '" style="color:#6B7288;text-decoration:underline;">Ne plus recevoir ces rappels</a></p>' +
    '</td></tr></table></td></tr></table></body></html>';
}

export function pushCopy(c: Candidate): { title: string; message: string } {
  return {
    title: "Votre panier vous attend",
    message: "Vos billets pour « " + eventTitle(c) + " » vous attendent. Finalisez votre achat quand vous voulez.",
  };
}

/** Masks an address for dry-run output / logs: j***@gmail.com */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [l, d] = email.split("@");
  return (l ? l[0] : "") + "***@" + (d || "");
}
