// deno-lint-ignore-file no-explicit-any
/**
 * WhatsApp in-chat ticket booking: pure logic (no I/O), unit-tested with Vitest.
 *
 * - parse inbound buyer messages from a Meta webhook payload
 * - Burkina phone normalization and Orange / Moov / Telecel detection
 * - Orange Money USSD code
 * - 12h-after delisting window (same rule as src/utils/eventDisplay.ts)
 * - deep-link keyword matching, multi-date grouping (day -> time)
 * - French copy (always "vous") and interactive message builders
 * - the booking state machine: reduceBooking(session, input, deps) -> { session, replies }
 */
import { isOptOutKeyword } from "../_shared/whatsappPromo.ts";
import { normalizeE164 } from "../_shared/whatsappPhone.ts";

export const SITE_ORIGIN = "https://tembas.com";
export const SUPPORT_WHATSAPP_DISPLAY = "+226 74 75 08 15";
export const SUPPORT_WHATSAPP_LINK = "https://wa.me/22674750815";
export const MAX_LIST_ROWS = 10;
export const MAX_PROCESSED_IDS = 50;
export const MAX_QUANTITY = 10;
export const LISTING_GRACE_MS = 12 * 60 * 60 * 1000;
/** Meta limits. Reply buttons longer than 20 characters are cut by WhatsApp. */
export const MAX_BUTTON_TITLE = 20;
export const MAX_INTERACTIVE_BODY = 1024;
/** Live store pages of the buyer app: same links as src/config/appLinks.ts. */
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=app.rork.temba";
export const APP_STORE_URL = "https://apps.apple.com/app/temba/id6748848506";
/** A ticket delivery that did not finish within this time may be started again. */
export const DELIVERY_LEASE_MS = 60 * 1000;
/** A session left untouched for this long starts again from the menu. */
export const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

export type Step =
  | "idle"
  | "choose_event"
  | "choose_day"
  | "choose_date"
  | "choose_tier"
  | "choose_quantity"
  | "confirm_phone"
  | "enter_phone"
  | "edit_name"
  | "edit_contact"
  | "orange_otp"
  | "awaiting_payment"
  | "delivering"
  | "support";

export type Provider = "orange-money-bf" | "moov-money";

export type Session = {
  phone: string;
  step: Step;
  event_id: string | null;
  event_date_id: string | null;
  ticket_type_id: string | null;
  quantity: number | null;
  provider: string | null;
  payer_phone: string | null;
  unit_price: number | null;
  total_amount: number | null;
  order_id: string | null;
  payment_id: string | null;
  state: Record<string, any>;
  processed_message_ids: string[];
  updated_at?: string | null;
};

export function emptySession(phone: string): Session {
  return {
    phone,
    step: "idle",
    event_id: null,
    event_date_id: null,
    ticket_type_id: null,
    quantity: null,
    provider: null,
    payer_phone: null,
    unit_price: null,
    total_amount: null,
    order_id: null,
    payment_id: null,
    state: {},
    processed_message_ids: [],
    updated_at: null,
  };
}

// ───────────────────────────── inbound parsing ─────────────────────────────

export type InboundMessage = {
  id: string;
  /** Sender wa id, digits only (e.g. "22670123456"). */
  from: string;
  /** Typed text, or the title of the tapped button / list row. */
  text: string;
  /** Button or list row id when the buyer tapped an interactive option. */
  replyId: string | null;
  kind: "text" | "button" | "list" | "other";
  profileName: string | null;
};

/** Flattens entry[].changes[].value.messages[] into buyer messages. Statuses are ignored. */
export function parseInboundMessages(payload: any): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value;
      const names = new Map<string, string>();
      for (const c of Array.isArray(value?.contacts) ? value.contacts : []) {
        if (c?.wa_id && c?.profile?.name) names.set(String(c.wa_id), String(c.profile.name));
      }
      for (const msg of Array.isArray(value?.messages) ? value.messages : []) {
        const from = String(msg?.from ?? "").replace(/\D/g, "");
        if (!msg?.id || from.length < 8 || from.length > 15) continue;
        let text = "";
        let replyId: string | null = null;
        let kind: InboundMessage["kind"] = "other";
        if (msg.type === "text") {
          text = String(msg?.text?.body ?? "");
          kind = "text";
        } else if (msg.type === "interactive" && msg?.interactive?.button_reply) {
          text = String(msg.interactive.button_reply.title ?? "");
          replyId = String(msg.interactive.button_reply.id ?? "") || null;
          kind = "button";
        } else if (msg.type === "interactive" && msg?.interactive?.list_reply) {
          text = String(msg.interactive.list_reply.title ?? "");
          replyId = String(msg.interactive.list_reply.id ?? "") || null;
          kind = "list";
        } else if (msg.type === "button") {
          text = String(msg?.button?.text ?? msg?.button?.payload ?? "");
          replyId = msg?.button?.payload ? String(msg.button.payload) : null;
          kind = "button";
        }
        out.push({ id: String(msg.id), from, text, replyId, kind, profileName: names.get(from) ?? null });
      }
    }
  }
  return out;
}

export function rememberMessageId(ids: string[] | null | undefined, id: string): string[] {
  const list = Array.isArray(ids) ? ids.filter((x) => x !== id) : [];
  list.push(id);
  return list.slice(-MAX_PROCESSED_IDS);
}

export function alreadyProcessed(ids: string[] | null | undefined, id: string): boolean {
  return Array.isArray(ids) && ids.includes(id);
}

// ───────────────────────────── text helpers ─────────────────────────────

/** Lowercase, no accents, punctuation -> spaces. */
export function normalizeText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const HELP_WORDS = new Set(["aide", "support", "agent", "humain", "conseiller", "assistance"]);
const MENU_WORDS = new Set([
  "menu", "bonjour", "bonsoir", "salut", "hello", "hi", "coucou", "billets", "billet", "reserver",
  "reservation", "acheter", "ticket", "tickets", "start", "demarrer", "recommencer",
]);
const CANCEL_WORDS = new Set(["annuler", "stop reservation", "quitter"]);

export function isHelpKeyword(text: unknown): boolean {
  return HELP_WORDS.has(normalizeText(text));
}
export function isMenuKeyword(text: unknown): boolean {
  return MENU_WORDS.has(normalizeText(text));
}
export function isCancelKeyword(text: unknown): boolean {
  return CANCEL_WORDS.has(normalizeText(text));
}

/** Typed quantity: an integer 1..10, optionally "2 billets". Null otherwise. */
export function parseQuantity(text: unknown): number | null {
  const m = /^(\d{1,2})(\s*(billets?|tickets?|places?))?$/.exec(normalizeText(text));
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= MAX_QUANTITY ? n : null;
}

/** Orange Money OTP: exactly 6 digits (spaces allowed). */
export function parseOtp(text: unknown): string | null {
  const d = String(text ?? "").replace(/[\s.-]/g, "");
  return /^\d{6}$/.test(d) ? d : null;
}

// ───────────────────────────── phones & operators ─────────────────────────────

export const BF_PREFIXES: Record<"MOOV" | "ORANGE" | "TELECEL", string[]> = {
  MOOV: ["01", "02", "03", "50", "51", "52", "53", "60", "61", "62", "63", "70", "71", "72", "73"],
  ORANGE: ["04", "05", "06", "07", "44", "45", "46", "54", "55", "56", "57", "64", "65", "66", "67", "74", "75", "76", "77"],
  TELECEL: ["58", "68", "69", "78", "79"],
};

/** Burkina number -> "226XXXXXXXX" (digits, no +), or null. Same rules as toBfMsisdn in create-pawapay-payment. */
export function normalizeBfMsisdn(raw: unknown): string | null {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("00226")) d = d.slice(2);
  if (d.length === 8) return "226" + d;
  if (d.length === 9 && d.startsWith("0")) return "226" + d.slice(1);
  if (d.startsWith("226")) {
    const local = d.slice(3);
    if (local.length === 8) return d;
    if (local.length === 9 && local.startsWith("0") && local[1] !== "0") return "226" + local.slice(1);
    if (local.length === 7 && /^[1-7]/.test(local)) return "2260" + local;
  }
  const z = d.replace(/^0+/, "");
  if (z.length === 8 && d.length > 8 && !d.startsWith("226")) return "226" + z;
  return null;
}

export type Operator = "ORANGE" | "MOOV" | "TELECEL" | null;

export function detectOperator(msisdn: unknown): Operator {
  const d = normalizeBfMsisdn(msisdn);
  if (!d) return null;
  const p = d.slice(3, 5);
  for (const op of ["MOOV", "ORANGE", "TELECEL"] as const) {
    if (BF_PREFIXES[op].includes(p)) return op;
  }
  return null;
}

export function providerForOperator(op: Operator): Provider | null {
  if (op === "ORANGE") return "orange-money-bf";
  if (op === "MOOV") return "moov-money";
  return null;
}

export function operatorOfProvider(provider: unknown): Operator {
  const p = String(provider ?? "").toLowerCase();
  if (p.startsWith("orange")) return "ORANGE";
  if (p.startsWith("moov")) return "MOOV";
  return null;
}

export function operatorLabel(op: Operator): string {
  return op === "ORANGE" ? "Orange Money" : op === "MOOV" ? "Moov Money" : op === "TELECEL" ? "Telecel" : "";
}

/** "22670123456" -> "70 12 34 56" */
export function formatLocalPhone(msisdn: unknown): string {
  const d = normalizeBfMsisdn(msisdn);
  if (!d) return String(msisdn ?? "");
  return d.slice(3).replace(/(\d{2})(?=\d)/g, "$1 ");
}

/** Any number for display: "+226 70 12 34 56", "+1 917 403 8532", otherwise "+<digits>". */
export function formatContactPhone(raw: unknown): string {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return "";
  if (/^226\d{8}$/.test(d)) return "+226 " + formatLocalPhone(d);
  const us = /^1(\d{3})(\d{3})(\d{4})$/.exec(d);
  if (us) return "+1 " + us[1] + " " + us[2] + " " + us[3];
  const fr = /^33(\d)(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(d);
  if (fr) return "+33 " + fr.slice(1).join(" ");
  return "+" + d;
}

/** WhatsApp sender id (always with its country code, no "+") -> E.164. */
export function waIdToE164(waId: unknown): string | null {
  const d = String(waId ?? "").replace(/\D/g, "");
  return d.length === 8 ? normalizeE164(d) : normalizeE164("+" + d);
}

/** Buyer name from WhatsApp or typed: plain text without emoji, 2 letters at least, 60 characters at most. */
export function cleanBuyerName(raw: unknown): string | null {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{Zs}'’.-]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s'’.-]+|[\s'’-]+$/g, "")
    .slice(0, 60)
    .trim();
  return (s.match(/\p{L}/gu) ?? []).length >= 2 ? s : null;
}

/** Looks like the buyer typed a phone number (at least 8 digits, mostly digits). */
export function looksLikePhone(text: unknown): boolean {
  const s = String(text ?? "").trim();
  const digits = s.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 && /^[+\d\s().-]+$/.test(s);
}

// ───────────────────────────── money & dates ─────────────────────────────

/** 1000 -> "1 000 F" (regular spaces, safe in WhatsApp). */
export function formatFcfa(amount: unknown): string {
  const n = Math.round(Number(amount) || 0);
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " F";
}

export function orangeUssdCode(amount: unknown): string {
  return "*144*4*6*" + Math.round(Number(amount) || 0) + "#";
}

const MONTHS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const MONTHS_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const DAYS_FR = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const DAYS_LONG = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];

/** "YYYY-MM-DD..." -> parts, read as a calendar day. Never new Date("YYYY-MM-DD"). */
export function parseDay(value: unknown): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? "").trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}

export function ymd(value: unknown): string {
  return String(value ?? "").split("T")[0];
}

export function addDays(day: string, days: number): string {
  const p = parseDay(day);
  if (!p) return "";
  return new Date(Date.UTC(p.y, p.m - 1, p.d + days)).toISOString().slice(0, 10);
}

function weekday(day: string): number {
  const p = parseDay(day);
  return p ? new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() : 0;
}

/** "2026-12-26" -> "sam. 26 déc." */
export function shortDay(day: unknown): string {
  const p = parseDay(day);
  if (!p) return "";
  return DAYS_FR[weekday(ymd(day))] + " " + p.d + " " + MONTHS_SHORT[p.m - 1];
}

/** "2026-12-26" -> "samedi 26 décembre" (with year when different from the current year). */
export function longDay(day: unknown, currentYear?: number): string {
  const p = parseDay(day);
  if (!p) return "";
  const year = currentYear && currentYear !== p.y ? " " + p.y : "";
  return DAYS_LONG[weekday(ymd(day))] + " " + (p.d === 1 ? "1er" : String(p.d)) + " " + MONTHS_FR[p.m - 1] + year;
}

/** "20:30:00" -> "20h30"; "20:00" -> "20h". */
export function clockText(time: unknown): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time ?? "").trim());
  if (!m) return "";
  const h = Number(m[1]);
  return m[2] === "00" ? h + "h" : h + "h" + m[2];
}

function parseClock(time: unknown): { hour: number; minute: number } | null {
  const m = /(\d{1,2}):(\d{2})/.exec(String(time ?? ""));
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** Ouagadougou is UTC+0 all year. */
function ouagaInstant(day: string, hour = 0, minute = 0): number {
  const p = parseDay(day);
  if (!p) return NaN;
  return Date.UTC(p.y, p.m - 1, p.d, hour, minute);
}

/** End of a day: end_time (next morning when overnight), otherwise next midnight. */
export function endOfDay(day: string, startTime?: string | null, endTime?: string | null): number {
  const end = parseClock(endTime);
  if (!end) return ouagaInstant(addDays(day, 1), 0, 0);
  const start = parseClock(startTime);
  const overnight = Boolean(start && (end.hour < start.hour || (end.hour === start.hour && end.minute < start.minute)));
  return ouagaInstant(overnight ? addDays(day, 1) : day, end.hour, end.minute);
}

/** Still listable: before end + 12 hours. */
export function withinListingWindow(day: string, nowMs: number, startTime?: string | null, endTime?: string | null): boolean {
  if (!parseDay(day)) return true;
  return nowMs < endOfDay(day, startTime, endTime) + LISTING_GRACE_MS;
}

export function isActiveDateStatus(status: unknown): boolean {
  if (status == null || String(status).trim() === "") return true;
  return String(status).toLowerCase() === "active";
}

export function truncate(text: unknown, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

// ───────────────────────────── events, dates, tiers ─────────────────────────────

export type EventRow = {
  id: string;
  slug?: string | null;
  title?: string | null;
  date?: string | null;
  time?: string | null;
  city?: string | null;
  location?: string | null;
  venue?: string | null;
  image_url?: string | null;
  status?: string | null;
  is_permanent?: boolean | null;
  deleted_at?: string | null;
  ticket_types?: TicketTypeRow[] | null;
};

export type TicketTypeRow = {
  id: string;
  event_id?: string;
  name?: string | null;
  price?: number | null;
  available?: number | null;
  max_per_order?: number | null;
  sales_enabled?: boolean | null;
  is_active?: boolean | null;
  is_paused?: boolean | null;
  on_sale?: boolean | null;
  status?: string | null;
};

export type DateRow = {
  id: string;
  event_id: string;
  date: string;
  start_time?: string | null;
  end_time?: string | null;
  status?: string | null;
};

export type DateOption = {
  /** event_dates.id, or null for a single-day event without event_dates rows. */
  id: string | null;
  day: string;
  start_time: string | null;
  end_time: string | null;
};

/** Ticket types a buyer can pick: sales on, stock left, paid price. */
export function sellableTicketTypes(types: TicketTypeRow[] | null | undefined): TicketTypeRow[] {
  return (types ?? []).filter((t) => {
    if (t.sales_enabled !== true) return false;
    if (t.is_active === false || t.is_paused === true || t.on_sale === false) return false;
    if (String(t.status ?? "").toUpperCase() === "PAUSED" || String(t.status ?? "").toUpperCase() === "SOLD_OUT") return false;
    if (!(Number(t.available) > 0)) return false;
    if (!(Number(t.price) > 0)) return false;
    return true;
  });
}

/** Upcoming, ACTIVE dates of an event (12h grace per date), sorted by day then start time. */
export function upcomingDates(event: EventRow, rows: DateRow[] | null | undefined, nowMs: number): DateOption[] {
  const active = (rows ?? [])
    .filter((r) => r.event_id === event.id && isActiveDateStatus(r.status) && parseDay(r.date))
    .map((r) => ({ id: r.id, day: ymd(r.date), start_time: r.start_time ?? null, end_time: r.end_time ?? null }));
  if (active.length === 0) {
    const day = ymd(event.date);
    if (!parseDay(day)) return event.is_permanent ? [{ id: null, day: "", start_time: null, end_time: null }] : [];
    if (event.is_permanent || withinListingWindow(day, nowMs, event.time ?? null, null)) {
      return [{ id: null, day, start_time: event.time ?? null, end_time: null }];
    }
    return [];
  }
  return active
    .filter((d) => event.is_permanent || withinListingWindow(d.day, nowMs, d.start_time, d.end_time))
    .sort((a, b) => (a.day + String(a.start_time ?? "")).localeCompare(b.day + String(b.start_time ?? "")));
}

/** Event is listable while its last day is inside the 12h grace window. */
export function isEventListable(event: EventRow, rows: DateRow[] | null | undefined, nowMs: number): boolean {
  if (String(event.status ?? "").toUpperCase() !== "PUBLISHED") return false;
  if (event.deleted_at) return false;
  if (sellableTicketTypes(event.ticket_types).length === 0) return false;
  return upcomingDates(event, rows, nowMs).length > 0;
}

export type DatePlan =
  | { mode: "none" }
  | { mode: "auto"; date: DateOption }
  | { mode: "list"; dates: DateOption[] }
  | { mode: "days"; days: string[]; truncated: boolean };

/** 1 date -> auto; 2..10 -> list; >10 -> pick the day first (up to 10 days), then the time. */
export function planDateSelection(dates: DateOption[]): DatePlan {
  if (dates.length === 0) return { mode: "none" };
  if (dates.length === 1) return { mode: "auto", date: dates[0] };
  if (dates.length <= MAX_LIST_ROWS) return { mode: "list", dates };
  const days = [...new Set(dates.map((d) => d.day))].sort();
  if (days.length === 1) return { mode: "list", dates: dates.slice(0, MAX_LIST_ROWS) };
  return { mode: "days", days: days.slice(0, MAX_LIST_ROWS), truncated: days.length > MAX_LIST_ROWS };
}

const STOP_TOKENS = new Set(["le", "la", "les", "de", "du", "des", "je", "veux", "un", "une", "billet", "billets", "pour", "bonjour", "salut", "reserver", "acheter"]);

/** Events whose slug or title matches the buyer's keyword ("bobo" -> Festival Bobo Ambiance). */
export function matchEventsByKeyword(keyword: unknown, events: EventRow[]): EventRow[] {
  const q = normalizeText(keyword);
  if (!q || isMenuKeyword(q) || isHelpKeyword(q)) return [];
  const slugQ = q.replace(/ /g, "-");
  const exact = events.filter((e) => String(e.slug ?? "").toLowerCase() === slugQ || normalizeText(e.title) === q);
  if (exact.length) return exact;
  const tokens = q.split(" ").filter((t) => t.length >= 3 && !STOP_TOKENS.has(t));
  if (!tokens.length) return [];
  return events.filter((e) => {
    const hay = " " + normalizeText(e.title) + " " + normalizeText(String(e.slug ?? "").replace(/-/g, " ")) + " " + normalizeText(e.city) + " ";
    return tokens.every((t) => hay.includes(t));
  });
}

export function dateLabel(d: DateOption, withDay = true): string {
  const t = clockText(d.start_time);
  const day = d.day ? (withDay ? shortDay(d.day) : "") : "";
  return [day, t].filter(Boolean).join(" · ") || "Date à confirmer";
}

// ───────────────────────────── outgoing messages ─────────────────────────────

export type Button = { id: string; title: string };
export type ListRow = { id: string; title: string; description?: string };
export type Header = { type: "image"; link: string } | { type: "text"; text: string };
export type OutMessage =
  | { type: "text"; body: string }
  | { type: "buttons"; body: string; buttons: Button[]; header?: Header }
  | { type: "image"; mediaId: string; caption: string }
  | { type: "list"; body: string; button: string; rows: ListRow[]; sectionTitle?: string };

export function textMessage(body: string): OutMessage {
  return { type: "text", body };
}
export function buttonsMessage(body: string, buttons: Button[], header?: Header): OutMessage {
  return {
    type: "buttons",
    body,
    buttons: buttons.slice(0, 3).map((b) => ({ id: b.id, title: truncate(b.title, MAX_BUTTON_TITLE) })),
    ...(header ? { header } : {}),
  };
}
export function listMessage(body: string, button: string, rows: ListRow[], sectionTitle?: string): OutMessage {
  return {
    type: "list",
    body,
    button: truncate(button, 20),
    rows: rows.slice(0, MAX_LIST_ROWS).map((r) => ({
      id: r.id,
      title: truncate(r.title, 24),
      ...(r.description ? { description: truncate(r.description, 72) } : {}),
    })),
    sectionTitle,
  };
}

/** Cloud API payload for one reply to a wa id (digits). */
export function buildOutgoingPayload(to: string, msg: OutMessage): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (msg.type === "text") return { ...base, type: "text", text: { preview_url: false, body: msg.body.slice(0, 4096) } };
  if (msg.type === "image") {
    return { ...base, type: "image", image: { id: msg.mediaId, caption: msg.caption.slice(0, 1024) } };
  }
  if (msg.type === "buttons") {
    const h = msg.header;
    return {
      ...base,
      type: "interactive",
      interactive: {
        type: "button",
        ...(h ? { header: h.type === "image" ? { type: "image", image: { link: h.link } } : { type: "text", text: truncate(h.text, 60) } } : {}),
        body: { text: msg.body.slice(0, MAX_INTERACTIVE_BODY) },
        action: { buttons: msg.buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title } })) },
      },
    };
  }
  return {
    ...base,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: msg.body.slice(0, MAX_INTERACTIVE_BODY) },
      action: {
        button: msg.button,
        sections: [{ ...(msg.sectionTitle ? { title: truncate(msg.sectionTitle, 24) } : {}), rows: msg.rows }],
      },
    },
  };
}

export const BTN = {
  MENU: "bk:menu",
  MORE_EVENTS: "bk:events:more",
  USE_WA_PHONE: "bk:phone:wa",
  OTHER_PHONE: "bk:phone:other",
  CHECK: "bk:check",
  RESTART: "bk:restart",
  RETRY_PAY: "bk:retry",
  CHANGE_PHONE: "bk:phone:change",
  RESUME: "bk:resume",
  CONFIRM_PAY: "bk:confirm",
  EDIT_NAME: "bk:edit:name",
  EDIT_NUMBERS: "bk:edit:numbers",
  EDIT_CONTACT: "bk:edit:contact",
  EDIT_PAYER: "bk:edit:payer",
  BACK_RECAP: "bk:recap",
  /** + event id: goes on from the event card. */
  OPEN: "bk:open:",
} as const;

// ───────────────────────────── French copy (vous) ─────────────────────────────

export const COPY = {
  welcome: (name?: string | null) =>
    "Bonjour" + (name ? " " + name.split(" ")[0] : "") + " et bienvenue sur Temba. Réservez vos billets ici, sans quitter WhatsApp.",
  chooseEvent: "Choisissez un événement :",
  noEvents: "Aucun événement n'est en vente sur Temba pour le moment. Écrivez « menu » plus tard pour revérifier.",
  keywordNone: (kw: string) => "Nous n'avons pas trouvé d'événement en vente pour « " + truncate(kw, 40) + " ».",
  eventGone: "Cet événement n'est plus en vente. Voici les événements disponibles :",
  eventButton: "Événements",
  moreEvents: "Voir plus d'événements",
  chooseDay: (title: string) => title + "\n\nChoisissez un jour :",
  chooseDate: (title: string) => title + "\n\nChoisissez une date :",
  chooseTime: (title: string, day: string) => title + "\n" + day + "\n\nChoisissez une séance :",
  daysButton: "Choisir un jour",
  datesButton: "Choisir une date",
  timesButton: "Choisir une séance",
  chooseTier: (title: string, when: string) =>
    title + (when ? "\n" + when : "") + "\n\nChoisissez votre tarif :",
  tierButton: "Choisir un tarif",
  noTiers: "Il ne reste plus de billets en vente pour cette date. Écrivez « menu » pour voir les autres événements.",
  soldOutTier: "Ce tarif est complet. Choisissez un autre tarif.",
  chooseQuantity: (tier: string, unit: string, max: number) =>
    tier + " : " + unit + " par billet.\n\nCombien de billets souhaitez-vous ? Touchez un bouton ou envoyez un nombre" +
    (max < 3 ? "." : " (1 à " + max + ")."),
  badQuantity: (max: number) => "Indiquez un nombre de billets entre 1 et " + max + ", ou touchez un bouton.",
  recap: (summary: string, name: string | null, contact: string, payer: string | null, op: Operator) =>
    summary +
    "\n\nNom : " + (name || "à indiquer") +
    "\nTéléphone : " + contact +
    "\nPaiement : " + (payer ? payer + (op ? " (" + operatorLabel(op) + ")" : "") : "numéro Orange Money ou Moov Money demandé à l'étape suivante") +
    "\n\nTout est correct ?",
  confirmPay: "Confirmer et payer",
  changeName: "Changer le nom",
  changeNumber: "Changer le numéro",
  whichNumber: (contact: string, payer: string | null) =>
    "Quel numéro souhaitez-vous changer ?\n\nNuméro du billet : " + contact + "\nNuméro de paiement : " + (payer || "pas encore indiqué"),
  contactNumber: "Numéro du billet",
  payerNumber: "Numéro de paiement",
  back: "Retour",
  askName: "Envoyez le nom et le prénom à inscrire sur le billet.",
  badName: "Ce nom n'est pas lisible. Envoyez le nom et le prénom en lettres, par exemple Awa Traoré.",
  askContact: "Envoyez le numéro à associer au billet. Hors du Burkina, commencez par l'indicatif, par exemple +33 6 12 34 56 78.",
  badContact: "Ce numéro n'est pas reconnu. Envoyez 8 chiffres pour le Burkina, ou commencez par + et l'indicatif du pays.",
  seeDates: "Voir les dates",
  chooseTicket: "Choisir mon billet",
  otherEvents: "Autres événements",
  priceSoon: "Prix bientôt disponible",
  askPhone: "Envoyez le numéro Orange Money ou Moov Money qui va payer (8 chiffres, ex. 70 12 34 56).",
  badPhone: "Ce numéro n'est pas reconnu. Envoyez un numéro du Burkina à 8 chiffres, par exemple 70 12 34 56.",
  telecel: "Les numéros Telecel ne sont pas encore acceptés. Envoyez un numéro Orange Money ou Moov Money.",
  unknownOperator: "Nous ne reconnaissons pas l'opérateur de ce numéro. Envoyez un numéro Orange Money ou Moov Money.",
  moovStarted: (total: string, phone: string) =>
    "Demande de paiement de " + total + " envoyée au " + phone + " (Moov Money).\n\n" +
    "Validez avec votre code PIN Moov Money sur votre téléphone. Votre billet arrivera ici dès la confirmation.",
  orangeAskOtp: (total: string, phone: string) =>
    "Paiement Orange Money de " + total + " avec le " + phone + ".\n\n" +
    "1. Composez " + orangeUssdCode(total.replace(/\D/g, "")) + " sur le téléphone du " + phone + ".\n" +
    "2. Envoyez-nous ici le code à 6 chiffres reçu.",
  badOtp: "Envoyez le code Orange Money à 6 chiffres, ou touchez « Recommencer ».",
  stillProcessing: "Paiement en cours de validation. Votre billet arrivera ici automatiquement dès la confirmation.",
  preparingTicket: "Paiement confirmé. Votre billet est en préparation et arrivera ici dans un instant.",
  delivering: "Votre billet arrive dans un instant.",
  orangeRejected: (reason: string) =>
    reason + "\n\nComposez " + "{ussd}" + " pour obtenir un nouveau code, puis envoyez-le ici.",
  checkPayment: "Vérifier paiement",
  restart: "Recommencer",
  retry: "Réessayer",
  changePhone: "Changer de numéro",
  paid: (name: string | null, title: string, count: number) =>
    "Paiement confirmé. Merci" + (name ? " " + name.split(" ")[0] : "") + ", " +
    (count > 1 ? "voici vos " + count + " billets" : "voici votre billet") + " pour " + title + ".",
  ticketLinkOnly: (count: number, link: string) =>
    (count > 1 ? "Vos billets sont disponibles ici : " : "Votre billet est disponible ici : ") + link,
  ticketCaption: (t: { index: number; total: number; title: string; tier: string; holder: string | null; when: string; link: string | null }) =>
    (t.total > 1 ? "Billet " + t.index + "/" + t.total + " · " : "") + t.title +
    "\n" + [t.tier, t.holder].filter(Boolean).join(" · ") +
    (t.when ? "\n" + t.when : "") +
    "\n\nPrésentez ce QR à l'entrée." +
    (t.link ? "\nLien de secours : " + t.link : ""),
  appInvite: (phone: string, count: number) =>
    "Retrouvez aussi " + (count > 1 ? "vos billets" : "votre billet") + " dans l'application Temba :\n\n" +
    "1. Téléchargez l'application\nAndroid : " + PLAY_STORE_URL + "\niPhone : " + APP_STORE_URL + "\n\n" +
    "2. Créez votre compte ou connectez-vous avec le même numéro : " + phone + "\n\n" +
    "3. Ouvrez « Mes billets »\n\n" +
    "Une fois affichés, vos billets restent consultables sans connexion. Vous pouvez aussi en transférer un à un proche. Bon événement !",
  pending: "Votre paiement n'est pas encore confirmé. Si vous n'avez pas encore validé, faites-le sur votre téléphone, puis touchez « Vérifier paiement ».",
  failed: "Le paiement n'a pas abouti. Vous pouvez réessayer ou changer de numéro.",
  noPaymentYet: "Aucun paiement en cours. Écrivez « menu » pour réserver un billet.",
  soldOut: "Désolé, il ne reste plus assez de billets pour cette demande. Choisissez une autre quantité ou un autre tarif.",
  priceChanged: "Le prix de ces billets vient de changer. Voici les tarifs à jour :",
  providerMismatch: "Ce numéro ne correspond pas à l'opérateur choisi. Envoyez un numéro Orange Money ou Moov Money.",
  genericError: "Le paiement n'a pas pu démarrer. Réessayez dans un instant ou changez de numéro.",
  help:
    "Pour parler à notre équipe, écrivez-nous sur le WhatsApp Temba : " + SUPPORT_WHATSAPP_DISPLAY + "\n" + SUPPORT_WHATSAPP_LINK +
    "\n\nVous pouvez reprendre votre réservation ici quand vous voulez.",
  resume: "Réserver un billet",
  supportPaused: "Notre équipe vous répond sur le WhatsApp Temba : " + SUPPORT_WHATSAPP_DISPLAY + ". Touchez « Réserver un billet » pour continuer ici.",
  cancelled: "Réservation annulée. Écrivez « menu » pour recommencer.",
  notUnderstood: "Touchez une option du message précédent, ou écrivez « menu » pour voir les événements.",
  unavailable: "La réservation par WhatsApp est momentanément indisponible. Réessayez plus tard ou réservez sur " + SITE_ORIGIN + ".",
};

// ───────────────────────────── state machine ─────────────────────────────

export type Tier = {
  id: string;
  name: string;
  price: number;
  original: number | null;
  available: number;
  maxPerOrder: number | null;
};

export type PaymentOutcome =
  | { kind: "started"; orderId: string | null; paymentId: string | null }
  | { kind: "pre_auth_required" }
  | { kind: "sold_out" }
  | { kind: "price_changed" }
  | { kind: "provider_mismatch" }
  | { kind: "invalid_otp"; message?: string | null }
  | { kind: "error"; message?: string | null };

export type PaymentStatus = {
  status: "completed" | "pending" | "failed" | "none";
  title: string | null;
  orderId?: string | null;
};

/** Live from-price of an event, from the event_from_prices view (same source as the web cards). */
export type FromPrice = { price: number; original: number | null; percent: number | null; endsAt: string | null };

export type EngineDeps = {
  now: () => number;
  /** Published events with their ticket types, already filtered to listable ones, soonest first. */
  listEvents: () => Promise<EventRow[]>;
  getEvent: (eventId: string) => Promise<EventRow | null>;
  /** Upcoming dates for the event (already filtered). */
  listDates: (event: EventRow) => Promise<DateOption[]>;
  /** Sellable tiers with live effective prices for the chosen date. */
  listTiers: (eventId: string, eventDateId: string | null) => Promise<Tier[]>;
  createPayment: (req: {
    eventId: string;
    eventDateId: string | null;
    ticketTypeId: string;
    quantity: number;
    amount: number;
    phone: string;
    provider: Provider;
    otp?: string;
    description: string;
    /** The buyer's WhatsApp number (session.phone), which can differ from the payer phone. */
    buyerWhatsApp?: string;
    /** Name and contact number confirmed in the recap (E.164). */
    buyerName?: string | null;
    contactPhone?: string | null;
  }) => Promise<PaymentOutcome>;
  paymentStatus: (orderId: string | null, paymentId: string | null) => Promise<PaymentStatus>;
  /** Poster URL WhatsApp can display (public https JPEG or PNG), or null. */
  posterUrl?: (event: EventRow) => Promise<string | null>;
  fromPrice?: (eventId: string) => Promise<FromPrice | null>;
};

/**
 * Work the handler does after the replies are sent: watch a started payment and send the ticket as soon
 * as it exists. "otp": the buyer already approved, so stay quiet for a few seconds first.
 * "push": the buyer was just told to approve on the phone. "ready": the payment is already completed.
 */
export type Watch = { mode: "otp" | "push" | "ready"; orderId: string };

export type ReduceResult = { session: Session; replies: OutMessage[]; watch?: Watch };

export function tierPriceLabel(t: Tier): string {
  return t.original && t.original > t.price ? formatFcfa(t.price) + " (au lieu de " + formatFcfa(t.original) + ")" : formatFcfa(t.price);
}

export function maxQuantityFor(t: Tier): number {
  return Math.max(1, Math.min(MAX_QUANTITY, t.available || MAX_QUANTITY, t.maxPerOrder && t.maxPerOrder > 0 ? t.maxPerOrder : MAX_QUANTITY));
}

function resetSelection(s: Session): Session {
  return {
    ...s,
    event_id: null,
    event_date_id: null,
    ticket_type_id: null,
    quantity: null,
    provider: null,
    payer_phone: null,
    unit_price: null,
    total_amount: null,
    order_id: null,
    payment_id: null,
    state: {},
  };
}

const CARRIED = ["buyer_name", "name_edited", "buyer_phone", "phone_edited", "last_delivered_order"] as const;

/** Buyer details and the last delivered order survive every state reset. */
export function carriedState(state: Record<string, any> | null | undefined): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of CARRIED) if (state?.[k] != null) out[k] = state[k];
  return out;
}

/** Date for a reply button: "sam. 26 déc. · 16h", without the weekday when that is over 20 characters. */
export function buttonDateLabel(d: DateOption): string {
  const full = dateLabel(d);
  if (full.length <= MAX_BUTTON_TITLE) return full;
  return truncate(full.replace(/^\S+ /, ""), MAX_BUTTON_TITLE);
}

export function eventPlace(e: { venue?: string | null; location?: string | null; city?: string | null }): string {
  const city = String(e.city ?? "").trim();
  let place = String(e.venue || e.location || "").replace(/\s+/g, " ").trim();
  if (!place) return city;
  if (!city) return place;
  const suffix = ", " + city;
  if (place.toLowerCase().endsWith(suffix.toLowerCase())) place = place.slice(0, -suffix.length);
  return normalizeText(place).includes(normalizeText(city)) ? place : place + ", " + city;
}

/** Real price line. An event without a real price is never called free. */
export function fromPriceLine(p: FromPrice | null, tiers: Tier[]): string {
  const paid = tiers.map((t) => t.price).filter((n) => n > 0);
  if (!p || !(p.price > 0)) {
    const low = tiers.filter((t) => t.price > 0).sort((a, b) => a.price - b.price)[0];
    if (!low) return COPY.priceSoon;
    const cut = low.original && low.original > low.price ? low.original : null;
    p = { price: low.price, original: cut, percent: cut ? Math.floor((1 - low.price / cut) * 100) || null : null, endsAt: null };
  }
  const price = p.price;
  const promo = p.original && p.original > price ? p : null;
  const several = new Set(paid).size > 1;
  const line = (promo || several ? "Dès " : "") + formatFcfa(price) + " CFA";
  if (!promo) return line;
  return line + " (au lieu de " + formatFcfa(p.original) + (promo.percent ? " · -" + promo.percent + " %" : "") + ")" +
    (promo.endsAt ? "\nPromo jusqu'au " + promoEnd(promo.endsAt) : "");
}

function promoEnd(iso: string): string {
  const at = new Date(iso); // full timestamp; Ouagadougou is UTC+0
  if (Number.isNaN(at.getTime())) return "";
  const day = at.toISOString().slice(0, 10);
  return shortDay(day) + " à " + clockText(at.toISOString().slice(11, 16));
}

export function eventCardBody(e: EventRow, dates: DateOption[], p: FromPrice | null, tiers: Tier[]): string {
  const days = [...new Set(dates.map((d) => d.day).filter(Boolean))].sort();
  const times = [...new Set(dates.map((d) => clockText(d.start_time)).filter(Boolean))];
  let when = "";
  if (days.length === 1) when = longDay(days[0]);
  else if (days.length === 2) when = shortDay(days[0]) + " et " + shortDay(days[1]);
  else if (days.length > 2) when = "Du " + shortDay(days[0]) + " au " + shortDay(days[days.length - 1]);
  if (when && times.length === 1) when += " · " + times[0];
  const body = ["*" + truncate(e.title || "Événement", 200) + "*", when, truncate(eventPlace(e), 200)].filter(Boolean).join("\n");
  return body + "\n\n" + fromPriceLine(p, tiers);
}

function eventWhen(e: EventRow, dates: DateOption[]): string {
  const days = [...new Set(dates.map((d) => d.day).filter(Boolean))].sort();
  if (!days.length) return e.city || e.location || "";
  const span = days.length === 1 ? shortDay(days[0]) : shortDay(days[0]) + " - " + shortDay(days[days.length - 1]);
  const place = e.city || "";
  return [span, place].filter(Boolean).join(" · ");
}

function summaryLine(s: Session): string {
  const st = s.state || {};
  const parts = [
    st.event_title,
    st.date_label,
    (s.quantity ?? 1) + " × " + (st.tier_name ?? "billet"),
  ].filter(Boolean);
  return parts.join("\n") + "\nTotal : " + formatFcfa(s.total_amount);
}

async function showEvents(s: Session, deps: EngineDeps, intro?: string, offset = 0): Promise<ReduceResult> {
  const events = await deps.listEvents();
  const base = { ...resetSelection(s) };
  if (!events.length) return { session: { ...base, step: "idle" }, replies: [textMessage(intro ? intro + "\n\n" + COPY.noEvents : COPY.noEvents)] };
  const pageSize = events.length > MAX_LIST_ROWS ? MAX_LIST_ROWS - 1 : MAX_LIST_ROWS;
  const start = offset >= events.length ? 0 : offset;
  const page = events.slice(start, start + pageSize);
  const rows: ListRow[] = [];
  for (const e of page) {
    const dates = await deps.listDates(e);
    rows.push({ id: "bk:event:" + e.id, title: String(e.title ?? "Événement"), description: eventWhen(e, dates) });
  }
  const next = start + pageSize;
  if (events.length > MAX_LIST_ROWS) {
    rows.push(next < events.length
      ? { id: "bk:events:more:" + next, title: COPY.moreEvents }
      : { id: "bk:events:more:0", title: "Revenir au début" });
  }
  const body = (intro ? intro + "\n\n" : "") + COPY.chooseEvent;
  return {
    session: { ...base, step: "choose_event", state: { event_ids: page.map((e) => e.id) } },
    replies: [listMessage(body, COPY.eventButton, rows, "Événements")],
  };
}

async function showTiers(s: Session, deps: EngineDeps, intro?: string): Promise<ReduceResult> {
  const tiers = s.event_id ? await deps.listTiers(s.event_id, s.event_date_id) : [];
  if (!tiers.length) {
    return { session: { ...s, step: "idle", ticket_type_id: null }, replies: [textMessage(COPY.noTiers), buttonsMessage("Voir les événements :", [{ id: BTN.MENU, title: "Voir les événements" }])] };
  }
  const st = s.state || {};
  const body = (intro ? intro + "\n\n" : "") + COPY.chooseTier(String(st.event_title ?? "Événement"), String(st.date_label ?? ""));
  return {
    session: { ...s, step: "choose_tier", ticket_type_id: null, quantity: null, state: { ...st, tier_ids: tiers.map((t) => t.id) } },
    replies: [listMessage(body, COPY.tierButton, tiers.map((t) => ({
      id: "bk:tier:" + t.id,
      title: String(t.name ?? "Billet"),
      description: tierPriceLabel(t),
    })), "Tarifs")],
  };
}

async function afterDateChosen(s: Session, deps: EngineDeps, d: DateOption | null): Promise<ReduceResult> {
  const st = { ...(s.state || {}) };
  st.date_label = d && d.day ? (longDay(d.day) + (clockText(d.start_time) ? " · " + clockText(d.start_time) : "")) : "";
  return await showTiers({ ...s, event_date_id: d?.id ?? null, state: st }, deps);
}

/** Event card: real poster, dates, venue and live price. The session already waits for the next choice. */
async function startEvent(s: Session, deps: EngineDeps, event: EventRow): Promise<ReduceResult> {
  const next = await openEvent(s, deps, event);
  if (next.session.step === "idle") return next;
  const [dates, poster, price] = await Promise.all([
    deps.listDates(event),
    deps.posterUrl ? deps.posterUrl(event).catch(() => null) : null,
    deps.fromPrice ? deps.fromPrice(event.id).catch(() => null) : null,
  ]);
  const tiers = await deps.listTiers(event.id, next.session.event_date_id);
  const buttons: Button[] = next.session.step === "choose_date" && dates.length <= 2
    ? dates.map((d, i) => ({ id: "bk:date:" + (d.id ?? "none:" + i), title: buttonDateLabel(d) }))
    : [{ id: BTN.OPEN + event.id, title: next.session.step === "choose_tier" ? COPY.chooseTicket : COPY.seeDates }];
  buttons.push({ id: BTN.MENU, title: COPY.otherEvents });
  const header: Header = poster ? { type: "image", link: poster } : { type: "text", text: "Temba" };
  return { session: next.session, replies: [buttonsMessage(eventCardBody(event, dates, price, tiers), buttons, header)] };
}

async function openEvent(s: Session, deps: EngineDeps, event: EventRow): Promise<ReduceResult> {
  const dates = await deps.listDates(event);
  const base: Session = { ...resetSelection(s), event_id: event.id, state: { event_title: String(event.title ?? "Événement") } };
  const plan = planDateSelection(dates);
  if (plan.mode === "none") {
    return { session: { ...base, step: "idle" }, replies: [textMessage(COPY.eventGone)] };
  }
  if (plan.mode === "auto") return await afterDateChosen(base, deps, plan.date);
  if (plan.mode === "list") {
    return {
      session: { ...base, step: "choose_date", state: { ...base.state, date_ids: plan.dates.map((d) => d.id) } },
      replies: [listMessage(COPY.chooseDate(String(event.title ?? "Événement")), COPY.datesButton, plan.dates.map((d, i) => ({
        id: "bk:date:" + (d.id ?? "none:" + i),
        title: dateLabel(d),
      })), "Dates")],
    };
  }
  return {
    session: { ...base, step: "choose_day", state: { ...base.state, days: plan.days } },
    replies: [listMessage(COPY.chooseDay(String(event.title ?? "Événement")), COPY.daysButton, plan.days.map((day) => ({
      id: "bk:day:" + day,
      title: longDay(day),
      description: dates.filter((d) => d.day === day).length + " séances",
    })), "Jours")],
  };
}

/** Number that will pay: the one chosen in the recap, otherwise the WhatsApp number when it can pay. */
function payerOf(s: Session): string | null {
  const p = normalizeBfMsisdn(s.payer_phone) ?? normalizeBfMsisdn(s.phone);
  return p && providerForOperator(detectOperator(p)) ? p : null;
}

function contactOf(s: Session): string {
  return s.state?.buyer_phone || waIdToE164(s.phone) || "+" + s.phone;
}

/** Last check before payment: order, name, contact number and payment number, all editable. */
function showRecap(s: Session, intro?: string): ReduceResult {
  const payer = payerOf(s);
  const body = COPY.recap(summaryLine(s), s.state?.buyer_name ?? null, formatContactPhone(contactOf(s)), payer ? formatLocalPhone(payer) : null, detectOperator(payer));
  const state = { ...s.state };
  delete state.payer_next;
  return {
    session: { ...s, step: "confirm_phone", state },
    replies: [buttonsMessage((intro ? intro + "\n\n" : "") + body, [
      { id: BTN.CONFIRM_PAY, title: COPY.confirmPay },
      { id: BTN.EDIT_NAME, title: COPY.changeName },
      { id: BTN.EDIT_NUMBERS, title: COPY.changeNumber },
    ])],
  };
}

async function confirmRecap(s: Session, deps: EngineDeps): Promise<ReduceResult> {
  if (!s.state?.buyer_name) return { session: { ...s, step: "edit_name" }, replies: [textMessage(COPY.askName)] };
  const payer = payerOf(s);
  if (!payer) return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.askPhone)] };
  return await startPayment(s, deps, payer);
}

export function paymentButtons(): Button[] {
  return [
    { id: BTN.CHECK, title: COPY.checkPayment },
    { id: BTN.RESTART, title: COPY.restart },
  ];
}

export function retryButtons(): Button[] {
  return [
    { id: BTN.RETRY_PAY, title: COPY.retry },
    { id: BTN.CHANGE_PHONE, title: COPY.changePhone },
    { id: BTN.MENU, title: "Menu" },
  ];
}

async function startPayment(s: Session, deps: EngineDeps, payer: string, otp?: string): Promise<ReduceResult> {
  const op = detectOperator(payer);
  const provider = providerForOperator(op);
  if (!provider) {
    return { session: { ...s, step: "enter_phone" }, replies: [textMessage(op === "TELECEL" ? COPY.telecel : COPY.unknownOperator)] };
  }
  const withPayer: Session = { ...s, payer_phone: payer, provider };
  if (provider === "orange-money-bf" && !otp) {
    return {
      session: { ...withPayer, step: "orange_otp" },
      replies: [buttonsMessage(COPY.orangeAskOtp(formatFcfa(s.total_amount), formatLocalPhone(payer)), [
        { id: BTN.CHANGE_PHONE, title: COPY.changePhone },
        { id: BTN.RESTART, title: COPY.restart },
      ])],
    };
  }
  const st = s.state || {};
  const outcome = await deps.createPayment({
    eventId: String(s.event_id),
    eventDateId: s.event_date_id,
    ticketTypeId: String(s.ticket_type_id),
    quantity: Number(s.quantity ?? 1),
    amount: Number(s.total_amount ?? 0),
    phone: payer,
    provider,
    buyerWhatsApp: s.phone,
    buyerName: st.buyer_name ?? null,
    contactPhone: contactOf(s),
    ...(otp ? { otp } : {}),
    description: ("Temba WhatsApp - " + String(st.event_title ?? "billets")).slice(0, 120),
  });
  switch (outcome.kind) {
    case "started":
      return {
        session: { ...withPayer, step: "awaiting_payment", order_id: outcome.orderId, payment_id: outcome.paymentId },
        // Orange: the code is the approval, so the ticket (or the pending message) is the next thing sent.
        replies: provider === "moov-money" || !outcome.orderId
          ? [buttonsMessage(provider === "moov-money" ? COPY.moovStarted(formatFcfa(s.total_amount), formatLocalPhone(payer)) : COPY.stillProcessing, paymentButtons())]
          : [],
        ...(outcome.orderId ? { watch: { mode: otp ? "otp" as const : "push" as const, orderId: outcome.orderId } } : {}),
      };
    case "pre_auth_required":
      return {
        session: { ...withPayer, step: "orange_otp" },
        replies: [buttonsMessage(COPY.orangeAskOtp(formatFcfa(s.total_amount), formatLocalPhone(payer)), [
          { id: BTN.CHANGE_PHONE, title: COPY.changePhone },
          { id: BTN.RESTART, title: COPY.restart },
        ])],
      };
    case "sold_out": {
      const r = await showTiers({ ...withPayer, order_id: null, payment_id: null }, deps, COPY.soldOut);
      return r;
    }
    case "price_changed": {
      const tiers = s.event_id ? await deps.listTiers(s.event_id, s.event_date_id) : [];
      const t = tiers.find((x) => x.id === s.ticket_type_id);
      const next = { ...withPayer, order_id: null, payment_id: null, unit_price: t ? t.price : s.unit_price };
      if (t) next.total_amount = t.price * Number(s.quantity ?? 1);
      return await showTiers(next, deps, COPY.priceChanged);
    }
    case "provider_mismatch":
      return { session: { ...withPayer, step: "enter_phone" }, replies: [textMessage(COPY.providerMismatch + "\n\n" + COPY.askPhone)] };
    case "invalid_otp":
      return {
        session: { ...withPayer, step: "orange_otp", order_id: null, payment_id: null },
        replies: [buttonsMessage(
          COPY.orangeRejected(outcome.message || "Ce code n'a pas été accepté.").replace("{ussd}", orangeUssdCode(s.total_amount)),
          [{ id: BTN.CHANGE_PHONE, title: COPY.changePhone }, { id: BTN.RESTART, title: COPY.restart }],
        )],
      };
    default:
      return {
        session: { ...withPayer, step: "awaiting_payment", order_id: null, payment_id: null },
        replies: [buttonsMessage(outcome.message ? String(outcome.message) + "\n\n" + COPY.genericError : COPY.genericError, retryButtons())],
      };
  }
}

async function checkPayment(s: Session, deps: EngineDeps): Promise<ReduceResult> {
  if (!s.order_id && !s.payment_id) {
    if (s.step === "orange_otp") {
      return { session: s, replies: [textMessage(COPY.badOtp)] };
    }
    return { session: s, replies: [buttonsMessage(COPY.noPaymentYet, [{ id: BTN.MENU, title: "Voir les événements" }])] };
  }
  const res = await deps.paymentStatus(s.order_id, s.payment_id);
  const orderId = res.orderId ?? s.order_id;
  if (res.status === "completed" && orderId) {
    return { session: { ...s, step: "awaiting_payment", order_id: orderId }, replies: [], watch: { mode: "ready", orderId } };
  }
  if (res.status === "failed") {
    // Forget the failed payment so « Réessayer » starts a new one.
    return { session: { ...s, step: "awaiting_payment", order_id: null, payment_id: null }, replies: [buttonsMessage(COPY.failed, retryButtons())] };
  }
  return { session: s, replies: [buttonsMessage(COPY.pending, paymentButtons())] };
}

function isRestart(input: InboundMessage): boolean {
  return input.replyId === BTN.RESTART || normalizeText(input.text) === "recommencer";
}

/** Apply one inbound buyer message to the session. Pure apart from deps. */
export async function reduceBooking(prev: Session, input: InboundMessage, deps: EngineDeps): Promise<ReduceResult> {
  const state: Record<string, any> = { ...(prev.state || {}) };
  const profile = cleanBuyerName(input.profileName);
  if (profile && !state.name_edited) state.buyer_name = profile;
  if (!state.phone_edited) state.buyer_phone = waIdToE164(prev.phone) ?? undefined;
  const r = await reduceStep({ ...prev, state }, input, deps);
  return { ...r, session: { ...r.session, state: { ...carriedState(state), ...r.session.state } } };
}

async function reduceStep(prev: Session, input: InboundMessage, deps: EngineDeps): Promise<ReduceResult> {
  let s: Session = { ...prev, state: { ...(prev.state || {}) } };

  // Session left too long: start over (keep dedup ids).
  const updated = s.updated_at ? Date.parse(s.updated_at) : NaN;
  if (Number.isFinite(updated) && deps.now() - updated > SESSION_TTL_MS && s.step !== "idle") {
    s = { ...resetSelection(s), step: "idle" };
  }

  const id = input.replyId ?? "";
  const typed = input.kind === "text" ? input.text : "";

  if (isHelpKeyword(typed)) {
    return {
      session: { ...s, step: "support", state: { ...s.state, resume_step: s.step === "support" ? s.state.resume_step ?? "idle" : s.step } },
      replies: [buttonsMessage(COPY.help, [{ id: BTN.RESUME, title: COPY.resume }])],
    };
  }

  if (s.step === "support" && id !== BTN.RESUME && !isMenuKeyword(typed) && !id.startsWith("bk:event:")) {
    if (!typed && !id) return { session: s, replies: [] };
    return { session: s, replies: [buttonsMessage(COPY.supportPaused, [{ id: BTN.RESUME, title: COPY.resume }])] };
  }
  if (s.step === "support" && id === BTN.RESUME) {
    const back = (s.state.resume_step as Step) || "idle";
    s = { ...s, step: back === "support" ? "idle" : back };
    if (s.step === "idle" || s.step === "choose_event") return await showEvents(s, deps);
    // otherwise fall through to re-prompt the saved step
    return await reprompt(s, deps);
  }

  if (isCancelKeyword(typed)) {
    return { session: { ...resetSelection(s), step: "idle" }, replies: [textMessage(COPY.cancelled)] };
  }

  if (s.step === "delivering" && id !== BTN.MENU && !isMenuKeyword(typed) && !id.startsWith("bk:event:")) {
    if (Number.isFinite(updated) && deps.now() - updated < DELIVERY_LEASE_MS) return { session: s, replies: [textMessage(COPY.delivering)] };
    return await checkPayment({ ...s, step: "awaiting_payment" }, deps); // the delivery was cut short: send again
  }

  if (id === BTN.CHECK) return await checkPayment(s, deps);

  if (id === BTN.MENU || id === BTN.RESTART || isMenuKeyword(typed) || isRestart(input)) {
    const greet = s.step === "idle" && !s.state?.seen ? COPY.welcome(input.profileName) : undefined;
    const r = await showEvents(s, deps, greet);
    r.session.state = { ...r.session.state, seen: true };
    return r;
  }

  if (id.startsWith("bk:events:more:")) {
    return await showEvents(s, deps, undefined, Number(id.slice("bk:events:more:".length)) || 0);
  }

  // Pick an event (from the list, by number, or by keyword) at any selection step before payment.
  const beforePayment = ["idle", "choose_event", "choose_day", "choose_date", "choose_tier", "choose_quantity", "confirm_phone", "enter_phone", "edit_name", "edit_contact"].includes(s.step);
  if (id.startsWith("bk:event:")) {
    const eventId = id.slice("bk:event:".length);
    const events = await deps.listEvents();
    const ev = events.find((e) => e.id === eventId);
    if (!ev) return await showEvents(s, deps, COPY.eventGone);
    return await startEvent(s, deps, ev);
  }

  if (id.startsWith(BTN.OPEN) && beforePayment) {
    const event = await deps.getEvent(id.slice(BTN.OPEN.length));
    if (!event) return await showEvents(s, deps, COPY.eventGone);
    return await openEvent(s, deps, event);
  }

  if (s.step === "idle" || s.step === "choose_event") {
    if (typed) {
      const events = await deps.listEvents();
      if (s.step === "choose_event" && /^\d{1,2}$/.test(typed.trim())) {
        const ids: string[] = s.state.event_ids ?? [];
        const pick = ids[Number(typed.trim()) - 1];
        const ev = events.find((e) => e.id === pick);
        if (ev) return await startEvent(s, deps, ev);
      }
      const matches = matchEventsByKeyword(typed, events);
      if (matches.length === 1) return await startEvent(s, deps, matches[0]);
      if (matches.length > 1) {
        const r = await showEvents(s, deps);
        const rows = matches.slice(0, MAX_LIST_ROWS);
        const list: ListRow[] = [];
        for (const e of rows) list.push({ id: "bk:event:" + e.id, title: String(e.title ?? "Événement"), description: eventWhen(e, await deps.listDates(e)) });
        r.session.state = { ...r.session.state, seen: true, event_ids: rows.map((e) => e.id) };
        r.replies = [listMessage(COPY.chooseEvent, COPY.eventButton, list, "Événements")];
        return r;
      }
      const greet = !s.state?.seen ? COPY.welcome(input.profileName) : undefined;
      const r = await showEvents(s, deps, [greet, COPY.keywordNone(typed)].filter(Boolean).join("\n\n"));
      r.session.state = { ...r.session.state, seen: true };
      return r;
    }
    return await showEvents(s, deps);
  }

  if (s.step === "choose_day") {
    const day = id.startsWith("bk:day:") ? id.slice("bk:day:".length) : "";
    const event = s.event_id ? await deps.getEvent(s.event_id) : null;
    if (!event) return await showEvents(s, deps, COPY.eventGone);
    const dates = await deps.listDates(event);
    const days: string[] = s.state.days ?? [];
    const chosen = day || (typed && /^\d{1,2}$/.test(typed.trim()) ? days[Number(typed.trim()) - 1] : "");
    if (!chosen || !dates.some((d) => d.day === chosen)) {
      return {
        session: s,
        replies: [listMessage(COPY.chooseDay(String(event.title ?? "Événement")), COPY.daysButton, days.map((d) => ({ id: "bk:day:" + d, title: longDay(d) })), "Jours")],
      };
    }
    const slots = dates.filter((d) => d.day === chosen);
    if (slots.length === 1) return await afterDateChosen(s, deps, slots[0]);
    return {
      session: { ...s, step: "choose_date", state: { ...s.state, day: chosen, date_ids: slots.slice(0, MAX_LIST_ROWS).map((d) => d.id) } },
      replies: [listMessage(COPY.chooseTime(String(event.title ?? "Événement"), longDay(chosen)), COPY.timesButton, slots.map((d, i) => ({
        id: "bk:date:" + (d.id ?? "none:" + i),
        title: clockText(d.start_time) || "Séance " + (i + 1),
      })), "Séances")],
    };
  }

  if (s.step === "choose_date") {
    const event = s.event_id ? await deps.getEvent(s.event_id) : null;
    if (!event) return await showEvents(s, deps, COPY.eventGone);
    const dates = await deps.listDates(event);
    const ids: (string | null)[] = s.state.date_ids ?? [];
    let picked: DateOption | undefined;
    if (id.startsWith("bk:date:")) {
      const key = id.slice("bk:date:".length);
      picked = key.startsWith("none:") ? dates.filter((d) => d.id === null)[Number(key.slice(5))] : dates.find((d) => d.id === key);
    } else if (typed && /^\d{1,2}$/.test(typed.trim())) {
      const key = ids[Number(typed.trim()) - 1];
      picked = key === null ? dates.find((d) => d.id === null) : dates.find((d) => d.id === key);
    }
    if (!picked) {
      const pool = s.state.day ? dates.filter((d) => d.day === s.state.day) : dates;
      return {
        session: s,
        replies: [listMessage(COPY.chooseDate(String(event.title ?? "Événement")), COPY.datesButton, pool.map((d, i) => ({
          id: "bk:date:" + (d.id ?? "none:" + i),
          title: s.state.day ? clockText(d.start_time) || "Séance " + (i + 1) : dateLabel(d),
        })), "Dates")],
      };
    }
    return await afterDateChosen(s, deps, picked);
  }

  if (s.step === "choose_tier") {
    const tiers = s.event_id ? await deps.listTiers(s.event_id, s.event_date_id) : [];
    let tier: Tier | undefined;
    if (id.startsWith("bk:tier:")) tier = tiers.find((t) => t.id === id.slice("bk:tier:".length));
    else if (typed && /^\d{1,2}$/.test(typed.trim())) tier = tiers.find((t) => t.id === (s.state.tier_ids ?? [])[Number(typed.trim()) - 1]);
    if (!tier) {
      if (id.startsWith("bk:tier:")) return await showTiers(s, deps, COPY.soldOutTier);
      return await showTiers(s, deps);
    }
    const max = maxQuantityFor(tier);
    const next: Session = {
      ...s,
      step: "choose_quantity",
      ticket_type_id: tier.id,
      unit_price: tier.price,
      state: { ...s.state, tier_name: tier.name, max_qty: max },
    };
    const buttons: Button[] = [1, 2, 3].filter((n) => n <= max).map((n) => ({ id: "bk:qty:" + n, title: String(n) }));
    return { session: next, replies: [buttonsMessage(COPY.chooseQuantity(tier.name, tierPriceLabel(tier), max), buttons)] };
  }

  if (s.step === "choose_quantity") {
    const max = Number(s.state.max_qty) || MAX_QUANTITY;
    const q = id.startsWith("bk:qty:") ? Number(id.slice("bk:qty:".length)) : parseQuantity(typed);
    if (!q || q < 1 || q > max) {
      const buttons: Button[] = [1, 2, 3].filter((n) => n <= max).map((n) => ({ id: "bk:qty:" + n, title: String(n) }));
      return { session: s, replies: [buttonsMessage(COPY.badQuantity(max), buttons)] };
    }
    // Re-check the live price and stock before asking for payment.
    const tiers = s.event_id ? await deps.listTiers(s.event_id, s.event_date_id) : [];
    const tier = tiers.find((t) => t.id === s.ticket_type_id);
    if (!tier) return await showTiers(s, deps, COPY.soldOutTier);
    if (q > maxQuantityFor(tier)) {
      return { session: { ...s, state: { ...s.state, max_qty: maxQuantityFor(tier) } }, replies: [textMessage(COPY.soldOut)] };
    }
    return showRecap({ ...s, quantity: q, unit_price: tier.price, total_amount: tier.price * q, state: { ...s.state, tier_name: tier.name } });
  }

  const inRecap = ["confirm_phone", "edit_name", "edit_contact", "enter_phone"].includes(s.step);
  if (inRecap) {
    if (id === BTN.CONFIRM_PAY) return await confirmRecap(s, deps);
    if (id === BTN.BACK_RECAP) return showRecap(s);
    if (id === BTN.EDIT_NAME) return { session: { ...s, step: "edit_name" }, replies: [textMessage(COPY.askName)] };
    if (id === BTN.EDIT_NUMBERS) {
      const payer = payerOf(s);
      return {
        session: { ...s, step: "confirm_phone" },
        replies: [buttonsMessage(COPY.whichNumber(formatContactPhone(contactOf(s)), payer ? formatLocalPhone(payer) : null), [
          { id: BTN.EDIT_CONTACT, title: COPY.contactNumber },
          { id: BTN.EDIT_PAYER, title: COPY.payerNumber },
          { id: BTN.BACK_RECAP, title: COPY.back },
        ])],
      };
    }
    if (id === BTN.EDIT_CONTACT) return { session: { ...s, step: "edit_contact" }, replies: [textMessage(COPY.askContact)] };
    if (id === BTN.EDIT_PAYER) {
      return { session: { ...s, step: "enter_phone", state: { ...s.state, payer_next: "recap" } }, replies: [textMessage(COPY.askPhone)] };
    }
    // Buttons of messages sent before the recap existed.
    if (id === BTN.USE_WA_PHONE) return await confirmRecap({ ...s, payer_phone: null }, deps);
    if (id === BTN.OTHER_PHONE) return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.askPhone)] };
  }

  if (s.step === "confirm_phone") {
    if (/^(oui|ok|yes|confirmer)$/.test(normalizeText(typed))) return await confirmRecap(s, deps);
    if (looksLikePhone(typed)) return await useTypedPhone({ ...s, state: { ...s.state, payer_next: "recap" } }, deps, typed);
    return showRecap(s);
  }

  if (s.step === "edit_name") {
    const name = cleanBuyerName(typed);
    if (!name) return { session: s, replies: [textMessage(typed ? COPY.badName : COPY.askName)] };
    return showRecap({ ...s, state: { ...s.state, buyer_name: name, name_edited: true } });
  }

  if (s.step === "edit_contact") {
    const phone = looksLikePhone(typed) ? normalizeE164(typed) : null;
    if (!phone) return { session: s, replies: [textMessage(typed ? COPY.badContact : COPY.askContact)] };
    return showRecap({ ...s, state: { ...s.state, buyer_phone: phone, phone_edited: true } });
  }

  if (s.step === "enter_phone") {
    if (looksLikePhone(typed)) return await useTypedPhone(s, deps, typed);
    return { session: s, replies: [textMessage(COPY.askPhone)] };
  }

  if (s.step === "orange_otp") {
    if (id === BTN.CHANGE_PHONE) return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.askPhone)] };
    const otp = parseOtp(typed);
    if (!otp) {
      return { session: s, replies: [buttonsMessage(COPY.badOtp, [{ id: BTN.CHANGE_PHONE, title: COPY.changePhone }, { id: BTN.RESTART, title: COPY.restart }])] };
    }
    return await startPayment(s, deps, String(s.payer_phone), otp);
  }

  if (s.step === "awaiting_payment") {
    if (id === BTN.CHANGE_PHONE) return { session: { ...s, step: "enter_phone", order_id: null, payment_id: null }, replies: [textMessage(COPY.askPhone)] };
    if (id === BTN.RETRY_PAY || /^(verifier|statut|paye|j ai paye)/.test(normalizeText(typed))) {
      if (id === BTN.RETRY_PAY && s.payer_phone && !s.order_id) return await startPayment({ ...s }, deps, String(s.payer_phone));
      return await checkPayment(s, deps);
    }
    if (s.order_id || s.payment_id) return await checkPayment(s, deps);
    return { session: s, replies: [buttonsMessage(COPY.genericError, retryButtons())] };
  }

  if (beforePayment) return await showEvents(s, deps);
  return { session: s, replies: [textMessage(COPY.notUnderstood)] };
}

async function useTypedPhone(s: Session, deps: EngineDeps, typed: string): Promise<ReduceResult> {
  const p = normalizeBfMsisdn(typed);
  if (!p) return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.badPhone)] };
  const op = detectOperator(p);
  if (op === "TELECEL") return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.telecel)] };
  if (!providerForOperator(op)) return { session: { ...s, step: "enter_phone" }, replies: [textMessage(COPY.unknownOperator)] };
  if (s.state?.payer_next === "recap") return showRecap({ ...s, payer_phone: p, provider: null });
  return await startPayment(s, deps, p);
}

async function reprompt(s: Session, deps: EngineDeps): Promise<ReduceResult> {
  switch (s.step) {
    case "choose_tier":
      return await showTiers(s, deps);
    case "choose_quantity": {
      const max = Number(s.state.max_qty) || MAX_QUANTITY;
      const buttons: Button[] = [1, 2, 3].filter((n) => n <= max).map((n) => ({ id: "bk:qty:" + n, title: String(n) }));
      return { session: s, replies: [buttonsMessage(COPY.chooseQuantity(String(s.state.tier_name ?? "Billet"), formatFcfa(s.unit_price), max), buttons)] };
    }
    case "confirm_phone":
      return showRecap(s);
    case "enter_phone":
      return { session: s, replies: [textMessage(COPY.askPhone)] };
    case "edit_name":
      return { session: s, replies: [textMessage(COPY.askName)] };
    case "edit_contact":
      return { session: s, replies: [textMessage(COPY.askContact)] };
    case "orange_otp":
      return { session: s, replies: [buttonsMessage(COPY.orangeAskOtp(formatFcfa(s.total_amount), formatLocalPhone(s.payer_phone)), [{ id: BTN.CHANGE_PHONE, title: COPY.changePhone }, { id: BTN.RESTART, title: COPY.restart }])] };
    case "awaiting_payment":
      return await checkPayment(s, deps);
    default:
      if (s.event_id && (s.step === "choose_day" || s.step === "choose_date")) {
        const ev = await deps.getEvent(s.event_id);
        if (ev) return await startEvent(s, deps, ev);
      }
      return await showEvents(s, deps);
  }
}

export { isOptOutKeyword };
