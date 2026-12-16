// deno-lint-ignore-file no-explicit-any
/**
 * WhatsApp MARKETING template temba_promo_evenement_v2. Pure helpers, no I/O, unit-tested.
 *
 * Approved on Meta (MARKETING, fr), checked 16 Dec 2026:
 *   HEADER text "Nouveau sur Temba" (no variable -> no header component)
 *   BODY   {{1}} event title, {{2}} city, {{3}} date in French ("26 décembre 2026")
 *   BUTTON 0: URL https://tembas.com/{{1}} -> "e/<slug>?utm_..." (or "events/<id>?utm_..." without slug)
 */
import { cleanParam } from "./whatsappCloud.ts";

export const PROMO_TEMPLATE_NAME = "temba_promo_evenement_v2";
export const PROMO_TEMPLATE_LANG = "fr";
export const SITE_ORIGIN = "https://tembas.com";

const MONTHS_FR = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

/** "2026-12-26" (or "2026-12-26T..." ) -> { y, m, d } read as a calendar day. Never goes through new Date(). */
export function parseLocalDate(value: unknown): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? "").trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

/** "2026-12-26" -> "26 décembre 2026"; "2026-12-01" -> "1er décembre 2026". */
export function frenchDate(value: unknown): string | null {
  const p = parseLocalDate(value);
  if (!p) return null;
  return (p.d === 1 ? "1er" : String(p.d)) + " " + MONTHS_FR[p.m - 1] + " " + p.y;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Suffix of the URL button. It must open the same event: /e/:slug, or /events/:id when there is no slug. */
export function promoButtonPath(event: { id: string; slug?: string | null }, withUtm = true): string {
  const slug = String(event.slug ?? "").trim();
  const base = SLUG_RE.test(slug) ? "e/" + slug : "events/" + event.id;
  if (!SLUG_RE.test(slug) && !UUID_RE.test(String(event.id))) throw new Error("event has neither a slug nor an id");
  if (!withUtm) return base;
  const campaign = SLUG_RE.test(slug) ? slug : String(event.id);
  return base + "?utm_source=whatsapp&utm_medium=promo&utm_campaign=" + encodeURIComponent(campaign);
}

export type PromoVars = { eventTitle: string; city: string; dateText: string; buttonPath: string };

export function promoVarsForEvent(event: {
  id: string;
  slug?: string | null;
  title?: string | null;
  city?: string | null;
  location?: string | null;
  date?: string | null;
}): PromoVars {
  return {
    eventTitle: cleanParam(event.title, 80),
    city: cleanParam(event.city || event.location, 40),
    dateText: cleanParam(frenchDate(event.date), 40),
    buttonPath: promoButtonPath(event),
  };
}

/** The Cloud API body for one recipient (digits-only wa id). */
export function buildPromoTemplateBody(to: string, vars: PromoVars, templateName = PROMO_TEMPLATE_NAME, lang = PROMO_TEMPLATE_LANG) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: templateName,
      language: { code: lang },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: vars.eventTitle },
            { type: "text", text: vars.city },
            { type: "text", text: vars.dateText },
          ],
        },
        {
          type: "button",
          sub_type: "url",
          index: "0",
          // Not cleanParam: a truncated URL would open the wrong page.
          parameters: [{ type: "text", text: vars.buttonPath }],
        },
      ],
    },
  };
}

/** Meta: the person turned off marketing messages from this business. */
export const META_MARKETING_STOPPED = 131050;

const OPT_OUT_WORDS = new Set(["stop", "arret", "arrete", "arreter", "desabonner", "desabonnement", "desinscrire", "unsubscribe"]);

/** "STOP", "stop", "Arrêt", "ARRET", "désabonner" (alone, any case, accents, punctuation around it). */
export function isOptOutKeyword(text: unknown): boolean {
  const word = String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return OPT_OUT_WORDS.has(word);
}

export type InboundOptOut = { phone: string; at: string };

/** Inbound messages whose text is an opt-out keyword: E.164 number and when it was sent. */
export function parseInboundOptOuts(payload: any, nowIso: string = new Date().toISOString()): InboundOptOut[] {
  const out = new Map<string, string>();
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const msg of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        const from = String(msg?.from ?? "").replace(/\D/g, "");
        if (from.length < 8 || from.length > 15) continue;
        const text = msg?.type === "text" ? msg?.text?.body : msg?.type === "button" ? (msg?.button?.text ?? msg?.button?.payload) : msg?.type === "interactive" ? (msg?.interactive?.button_reply?.title ?? msg?.interactive?.list_reply?.title) : null;
        if (!isOptOutKeyword(text)) continue;
        const ts = Number(msg?.timestamp);
        const at = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : nowIso;
        const phone = "+" + from;
        if (!out.has(phone) || out.get(phone)! < at) out.set(phone, at);
      }
    }
  }
  return [...out].map(([phone, at]) => ({ phone, at }));
}
