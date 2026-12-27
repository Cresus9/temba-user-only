import { formatTicketMoney } from "./ticketLocale.ts";
/** Shared HTML for Resend. Table layout + inline styles only.
 * Visual language adapted from 21st.dev Email Verification Card
 * (diarmuradi/verification-1) and Minimal Welcome Onboarding
 * (ziegfiroyt/onboarding3): centered mark, muted copy, digit cells, one CTA.
 */

export const EMAIL_FROM = "Temba <support@tembas.com>";

const INK = "#14172A";
const MUTE = "#6B7288";
const BRAND = "#3D3FE2";
const ACCENT = "#C68A1F";
const CREAM = "#FAF7F2";
const PAPER = "#FFFFFF";
const LINE = "#E6E1D8";
const FONT = "Inter,Helvetica,Arial,sans-serif";
const MARK = "https://tembas.com/temba-mark-navy.jpg";
const ORANGE = "https://tembas.com/orange-money-seeklogo.png";
const MOOV = "https://tembas.com/moov-money-transparent.png";

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


export function realEmail(email?: string | null): string | undefined {
  const trimmed = (email || "").trim().toLowerCase();
  if (!trimmed || trimmed.endsWith("@temba.temp") || !trimmed.includes("@")) return undefined;
  return trimmed;
}


function logoBlock() {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" align="center">
      <tr>
        <td style="width:56px;height:56px;border-radius:14px;background:${CREAM};border:1px solid ${LINE};text-align:center;vertical-align:middle;">
          <img src="${MARK}" width="36" height="36" alt="Temba" style="display:block;margin:10px auto;border:0;width:36px;height:36px;border-radius:6px;" />
        </td>
      </tr>
    </table>`;
}

export function tembaEmailLayout(opts: {
  preheader?: string;
  bodyHtml: string;
}): string {
  const preheader = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(opts.preheader)}</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:${CREAM};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CREAM};">
  <tr>
    <td align="center" style="padding:32px 12px;">
      <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;">
        <tr>
          <td style="background:${PAPER};border:1px solid ${LINE};border-radius:20px;padding:36px 32px 28px;box-shadow:0 18px 40px rgba(20,23,42,0.06);">
            ${opts.bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="padding:20px 8px 0;font-family:${FONT};text-align:center;">
            <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:${MUTE};">
              Temba · EZSTAY LLC · Ouagadougou<br>
              support@tembas.com · +226 74 75 08 15
            </p>
            <p style="margin:0;font-size:11px;color:${MUTE};">
              Message transactionnel. Vous le recevez parce qu’un compte ou un billet Temba est lié à cette adresse.
            </p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

export function ctaButton(href: string, label: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td align="center" style="background:${BRAND};border-radius:12px;">
        <a href="${href}" style="display:block;padding:14px 20px;font-family:${FONT};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`;
}

function stepRow(index: string, title: string, detail: string) {
  return `<tr>
    <td width="44" valign="top" style="padding:10px 12px 10px 0;">
      <div style="width:36px;height:36px;border-radius:10px;background:${CREAM};border:1px solid ${LINE};text-align:center;line-height:36px;font-family:${FONT};font-size:12px;font-weight:700;color:${BRAND};">${index}</div>
    </td>
    <td valign="top" style="padding:10px 0;font-family:${FONT};">
      <p style="margin:0 0 2px;font-size:14px;font-weight:700;color:${INK};">${title}</p>
      <p style="margin:0;font-size:13px;line-height:1.5;color:${MUTE};">${detail}</p>
    </td>
  </tr>`;
}

function paymentTrustRow() {
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto 8px;">
    <tr>
      <td style="padding:0 6px;"><img src="${ORANGE}" alt="Orange Money" width="28" height="28" style="display:block;border:0;width:28px;height:28px;border-radius:6px;" /></td>
      <td style="padding:0 6px;"><img src="${MOOV}" alt="Moov Money" width="36" height="22" style="display:block;border:0;height:22px;width:auto;" /></td>
      <td style="padding:0 6px;font-family:${FONT};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:${MUTE};font-weight:700;">Visa · Mastercard</td>
    </tr>
  </table>`;
}

export function otpCellsHtml(code: string) {
  const digits = escapeHtml(code).replace(/\D/g, "").slice(0, 6).split("");
  while (digits.length < 6) digits.push("·");
  const cells = digits
    .map(
      (d) =>
        `<td align="center" style="width:42px;height:52px;border:1px solid ${LINE};border-radius:10px;background:${CREAM};font-family:${FONT};font-size:22px;font-weight:800;color:${INK};letter-spacing:0;">${d}</td>`,
    )
    .join(`<td width="8"></td>`);
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="center"><tr>${cells}</tr></table>`;
}

export function recoveryCodeEmailHtml(code: string) {
  return tembaEmailLayout({
    preheader: `Code ${code} pour retrouver vos billets Temba.`,
    bodyHtml: `
      ${logoBlock()}
      <p style="margin:20px 0 0;font-family:${FONT};font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:${ACCENT};font-weight:700;text-align:center;">Vérification</p>
      <h1 style="margin:10px 0 8px;font-family:${FONT};font-size:26px;line-height:1.2;letter-spacing:-0.03em;font-weight:700;color:${INK};text-align:center;">Votre code</h1>
      <p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:1.6;color:${MUTE};text-align:center;">
        Entrez ces 6 chiffres pour retrouver les billets achetés sans compte.
      </p>
      ${otpCellsHtml(code)}
      <p style="margin:20px 0 24px;font-family:${FONT};font-size:12px;color:${MUTE};text-align:center;">Valable 10 minutes</p>
      ${ctaButton("https://tembas.com/find-tickets", "Ouvrir mes billets")}
      <p style="margin:22px 0 0;font-family:${FONT};font-size:12px;line-height:1.55;color:${MUTE};text-align:center;">
        Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail. Personne chez Temba ne vous demandera ce code.
      </p>
    `,
  });
}

// Public https PNGs (Supabase Storage, bucket event-images). Gmail blocks SVG and data: URIs,
// and tembas.com/email/* is not deployed (returns the SPA HTML), so the email hosts its own copies.
const EMAIL_ASSETS = "https://wlyncuwbzhzjafmqozcm.supabase.co/storage/v1/object/public/event-images/email-assets/v1";
export const TICKET_EMAIL_LOGO = `${EMAIL_ASSETS}/temba-logo-white-noR.png`;
const TICKET_DOME = `${EMAIL_ASSETS}/tk-dome-170x300.png`;
const TICKET_DOME_MOBILE = `${EMAIL_ASSETS}/tk-dome-536x190.png`;
// Phosphor icons (MIT) and Simple Icons (CC0), rendered to PNG.
const IC_TICKET = `${EMAIL_ASSETS}/ic-ticket-white.png`;
const IC_MAP_PIN = `${EMAIL_ASSETS}/ic-map-pin-brand.png`;
const IC_ID_CARD = `${EMAIL_ASSETS}/ic-id-card-mute.png`;
const IC_CLOCK = `${EMAIL_ASSETS}/ic-clock-brand.png`;
const IC_SUN = `${EMAIL_ASSETS}/ic-sun-brand.png`;
const IC_USERS = `${EMAIL_ASSETS}/ic-users-brand.png`;
const IC_ENVELOPE = `${EMAIL_ASSETS}/ic-envelope-brand.png`;
const SI_APPLE = `${EMAIL_ASSETS}/si-apple-ink.png`;
const SI_GOOGLE_PLAY = `${EMAIL_ASSETS}/si-googleplay-ink.png`;

export const WELCOME_EMAIL_SUBJECT = "Bienvenue sur Temba";

const WELCOME_ASSETS = "https://tembas.com/email";
const WELCOME_LOGO = `${WELCOME_ASSETS}/temba-logo-white-noR.png`;
const WELCOME_HERO = `${WELCOME_ASSETS}/welcome-hero-dots.png`;
const WELCOME_APPLE = `${WELCOME_ASSETS}/si-apple-ink.png`;
const WELCOME_PLAY = `${WELCOME_ASSETS}/si-googleplay-ink.png`;
const WELCOME_WA = `${WELCOME_ASSETS}/si-whatsapp-green.png`;
const WELCOME_MAIL = `${WELCOME_ASSETS}/ic-envelope-brand.png`;

export function welcomeEmailHtml(name: string) {
  const first = escapeHtml((name || "").trim().split(/\s+/)[0] || "");
  const greeting = first ? `Votre compte est ouvert, ${first}.` : "Votre compte est ouvert.";
  const preheader = "Votre compte Temba est ouvert.";
  const ic = (src: string, size = 16, mr = 6) =>
    `<img src="${src}" width="${size}" height="${size}" alt="" style="display:inline-block;width:${size}px;height:${size}px;border:0;vertical-align:-3px;margin-right:${mr}px;">`;

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bienvenue sur Temba</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Inter+Tight:wght@700;800&display=swap" rel="stylesheet">
<style>
body{margin:0!important;padding:0!important;width:100%!important;}
table{border-collapse:collapse;}
@media only screen and (max-width:620px){
  .wrap{width:100%!important;}
  .px{padding-left:18px!important;padding-right:18px!important;}
  .hero{padding:24px 20px 26px!important;}
  .hero-copy{padding-right:24px!important;}
  .h1{font-size:25px!important;}
  .ft{padding-left:18px!important;padding-right:18px!important;}
}
</style>
</head>
<body style="margin:0;padding:0;background:#FAF7F2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FAF7F2" style="background:#FAF7F2;">
<tr><td align="center" style="padding:20px 10px 32px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="wrap" bgcolor="#FFFFFF" style="width:600px;max-width:600px;background:#FFFFFF;border-radius:16px;">
<tr>
  <td class="hero" bgcolor="#3D3FE2" background="${WELCOME_HERO}" style="background-color:#3D3FE2;background-image:url('${WELCOME_HERO}');background-repeat:no-repeat;background-position:right top;background-size:100% auto;padding:28px 32px 42px;border-radius:16px 16px 0 0;">
    <img src="${WELCOME_LOGO}" width="105" height="24" alt="Temba" style="display:block;width:105px;height:24px;border:0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:380px;">
      <tr><td class="hero-copy">
        <p style="margin:26px 0 0;font:700 12px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#F6B84A;">Compte créé</p>
        <h1 class="h1" style="margin:8px 0 0;font:800 30px/1.15 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">${greeting}</h1>
        <p style="margin:10px 0 0;font:500 15px/1.55 'Inter',Helvetica,Arial,sans-serif;color:#FAF7F2;">Vous pouvez acheter des billets d’événements au Burkina, et les garder sur votre téléphone.</p>
      </td></tr>
    </table>
  </td>
</tr>
<tr>
  <td class="px" style="padding:26px 32px 8px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr>
        <td align="center" bgcolor="#3D3FE2" style="background:#3D3FE2;border-radius:10px;">
          <a href="https://tembas.com/events" style="display:block;padding:14px 18px;font:700 15px/1.2 'Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;text-decoration:none;">Voir les événements sur tembas.com</a>
        </td>
      </tr>
    </table>
  </td>
</tr>
<tr>
  <td class="px" style="padding:24px 32px 8px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#14172A" style="background:#14172A;border-radius:14px;">
      <tr><td style="padding:22px;">
        <p style="margin:0;font:700 11px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#F6B84A;">L’appli Temba</p>
        <p style="margin:8px 0 0;font:800 19px/1.25 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">Vos billets dans la poche</p>
        <p style="margin:8px 0 16px;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#F0EBE0;">Le même compte vous sert sur le site et dans l’application, sur Android et iPhone.</p>
        <a href="https://apps.apple.com/app/temba/id6748848506" style="display:inline-block;margin:0 8px 8px 0;padding:9px 16px;background:#FFFFFF;border-radius:10px;text-decoration:none;color:#14172A;font:700 15px/1.25 'Inter',Helvetica,Arial,sans-serif;">${ic(WELCOME_APPLE, 18, 8)}App Store</a>
        <a href="https://play.google.com/store/apps/details?id=app.rork.temba" style="display:inline-block;margin:0 0 8px;padding:9px 16px;background:#FFFFFF;border-radius:10px;text-decoration:none;color:#14172A;font:700 15px/1.25 'Inter',Helvetica,Arial,sans-serif;">${ic(WELCOME_PLAY, 18, 8)}Google Play</a>
      </td></tr>
    </table>
  </td>
</tr>
<tr>
  <td class="px" style="padding:20px 32px 28px;">
    <p style="margin:0;font:700 15px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#14172A;">Une question ?</p>
    <p style="margin:6px 0 0;font:500 14px/1.55 'Inter',Helvetica,Arial,sans-serif;color:#5C574C;">Écrivez-nous sur WhatsApp au <a href="https://wa.me/22674750815" style="color:#3D3FE2;font-weight:700;text-decoration:none;white-space:nowrap;">${ic(WELCOME_WA, 16, 4)}+226 74 75 08 15</a>, 7j/7.</p>
    <p style="margin:6px 0 0;font:500 14px/1.55 'Inter',Helvetica,Arial,sans-serif;color:#5C574C;">Ou à <a href="mailto:support@tembas.com" style="color:#3D3FE2;font-weight:700;text-decoration:none;white-space:nowrap;">${ic(WELCOME_MAIL, 16, 4)}support@tembas.com</a>.</p>
  </td>
</tr>
</table>
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="wrap" style="width:600px;max-width:600px;">
<tr><td class="ft" style="padding:22px 32px 0;text-align:center;font-family:Inter,Helvetica,Arial,sans-serif;">
  <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#5C574C;">
    Temba · EZSTAY LLC · Ouagadougou<br>
    support@tembas.com · +226 74 75 08 15
  </p>
  <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#5C574C;">
    <a href="https://tembas.com" style="color:#5C574C;text-decoration:underline;">tembas.com</a> ·
    <a href="https://tembas.com/terms" style="color:#5C574C;text-decoration:underline;">Conditions</a> ·
    <a href="https://tembas.com/privacy" style="color:#5C574C;text-decoration:underline;">Confidentialité</a>
  </p>
  <p style="margin:0;font-size:11px;color:#5C574C;">
    Message transactionnel. Vous le recevez parce qu’un compte Temba est lié à cette adresse.
  </p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export async function sendWelcomeEmailIfReal(
  email: string | null | undefined,
  name: string,
): Promise<boolean> {
  const to = realEmail(email);
  if (!to) {
    console.log("Skipping welcome email: address is missing or a @temba.temp placeholder");
    return false;
  }
  await sendResendEmail({
    to,
    subject: WELCOME_EMAIL_SUBJECT,
    html: welcomeEmailHtml(name),
  });
  return true;
}

const SI_WHATSAPP = `${EMAIL_ASSETS}/si-whatsapp-green.png`;
const icon = (src: string, size: number, mr = 6, valign = -3) =>
  `<img src="${src}" width="${size}" height="${size}" alt="" style="display:inline-block;width:${size}px;height:${size}px;border:0;vertical-align:${valign}px;margin-right:${mr}px;">`;

export interface TicketEmailTicket {
  id: string;
  name: string;
  price: number;
  qrSrc: string;
  qrAlt: string;
  number: string;
  /** Multi-date orders: this ticket's own date / time (else the order's). */
  dateLabel?: string;
  timeLabel?: string;
}

export interface TicketEmailLine {
  label: string;
  amount: number;
  /** Multi-date orders: date heading the line is grouped under. */
  group?: string;
}

export interface TicketEmailInput {
  buyerName?: string | null;
  eventTitle: string;
  whenLong: string;
  whenShort: string;
  dateLabel: string;
  timeLabel: string;
  subjectDate: string;
  timezoneLabel: string;
  venueLine: string;
  mapsUrl: string;
  posterUrl?: string | null;
  tickets: TicketEmailTicket[];
  lines: TicketEmailLine[];
  total: number;
  orderRef: string;
  paymentRef?: string | null;
  paidBy?: string | null;
  paidAt?: string | null;
  ticketsUrl: string;
  guestHint: boolean;
  hidePayment: boolean;
  /** Event currency (`events.currency`). Missing / XOF → FCFA, exactly as before. */
  currency?: string | null;
}

function row(label: string, value: string) {
  return `<tr><td style="padding:0 0 10px;font:500 11px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#6B6F86;">${label}</td></tr><tr><td class="ink" style="padding:0 0 14px;font:600 15px/1.35 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">${value}</td></tr>`;
}

function ticketBlock(input: TicketEmailInput, ticket: TicketEmailTicket, index: number) {
  const vip = ticket.name.trim().toLowerCase() === "vip";
  const tag = vip
    ? `<span style="font:800 30px/0.9 'Inter Tight','Inter',Helvetica,Arial,sans-serif;letter-spacing:-.02em;color:#F6B84A;">VIP</span>`
    : `<span style="display:inline-block;font:700 10.5px/1 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#FFFFFF;border:1.5px solid #C5C6F7;border-radius:6px;padding:6px 7px;">${escapeHtml(ticket.name.trim())}</span>`;
  const gold = vip ? "border-top:3px solid #F6B84A;" : "border-top:3px solid #FFFFFF;";
  const holder = (input.buyerName || "").trim();
  const field = (label: string, value: string, mono = false) =>
    `<tr><td style="padding:0 0 12px;"><span style="display:block;font:600 10.5px/1.1 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#5E6178;">${label}</span><span class="ink" style="display:block;margin-top:4px;font:600 ${mono ? "13px" : "14.5px"}/1.3 ${mono ? "'JetBrains Mono',Menlo,Consolas,monospace" : "'Inter',Helvetica,Arial,sans-serif"};color:#03061E;">${value}</span></td></tr>`;
  return `<tr><td style="padding:0 32px 16px;" class="px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="card" style="border:1px solid #E6E7EE;border-radius:16px;border-collapse:separate;background:#FFFFFF;">
    <tr>
      <td class="stack tkhd" width="172" valign="top" bgcolor="#3D3FE2" background="${TICKET_DOME}" style="width:172px;background-color:#3D3FE2;background-image:url('${TICKET_DOME}');background-repeat:no-repeat;background-position:50% 100%;background-size:172px auto;padding:18px 16px 18px 18px;">
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="tkin-hd" style="padding:0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td valign="top" height="30"><img src="${TICKET_EMAIL_LOGO}" width="74" height="17" alt="Temba" style="display:block;width:74px;height:17px;border:0;"></td>
              <td valign="top" align="right">${tag}</td></tr>
          <tr><td colspan="2" height="72" style="height:72px;font-size:0;line-height:0;">&nbsp;</td></tr>
          <tr><td colspan="2" style="padding:0 0 12px;font:700 18px/1.12 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">${escapeHtml(input.eventTitle)}</td></tr>
          <tr><td colspan="2">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td style="padding:0 12px 0 0;"><span style="display:block;font:600 10px/1.1 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#D9DAFB;">Date</span><span style="display:block;margin-top:4px;font:600 13px/1.2 'Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">${escapeHtml(ticket.dateLabel || input.dateLabel)}</span></td>
              <td><span style="display:block;font:600 10px/1.1 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#D9DAFB;">Heure</span><span style="display:block;margin-top:4px;font:600 13px/1.2 'Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">${escapeHtml((ticket.dateLabel ? ticket.timeLabel : input.timeLabel) || "—")}</span></td>
            </tr></table>
          </td></tr>
        </table>
       </td></tr></table>
      </td>
      <td class="stack tkbody" valign="top" style="${gold}padding:15px 16px 12px 18px;">
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="tkin-body" style="padding:0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          ${holder ? field("Détenteur", escapeHtml(holder)) : ""}
          ${field("Catégorie", `${escapeHtml(ticket.name.trim())}<span style="display:block;margin-top:1px;font:500 12.5px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#5E6178;">${formatTicketMoney(ticket.price, input.currency)}</span>`)}
          ${field("Lieu", escapeHtml(input.venueLine))}
          ${field("Billet · Commande", `${index + 1}/${input.tickets.length} · ${escapeHtml(input.orderRef)}`, true)}
          <tr><td style="border-top:1px solid #E6E7EE;padding:10px 0 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
              <td style="font:500 11.5px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#5E6178;">${icon(IC_ID_CARD, 14, 6, -3)}Billet nominatif · 1 QR = 1 entrée</td>
            </tr></table>
          </td></tr>
        </table>
       </td></tr></table>
      </td>
      <td class="stack qrcell" width="140" valign="middle" align="center" style="width:140px;border-left:2px dashed #E6E7EE;padding:16px 10px 14px;">
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="tkin-qr" align="center" style="padding:0;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr>
          <td bgcolor="#FFFFFF" style="background:#FFFFFF;padding:6px;">
            <img src="${ticket.qrSrc}" width="118" height="118" alt="${escapeHtml(ticket.qrAlt)}" class="qr" style="display:block;width:118px;height:118px;border:0;">
          </td></tr></table>
        <p style="margin:8px 0 0;font:600 11px/1.3 'JetBrains Mono',Menlo,Consolas,monospace;color:#5E6178;text-align:center;">Billet <b style="color:#03061E;">${escapeHtml(ticket.number)}</b></p>
       </td></tr></table>
      </td>
    </tr>
  </table>
</td></tr>`;
}

export function ticketEmailSubject(input: Pick<TicketEmailInput, "eventTitle" | "subjectDate">) {
  return `Vos billets · ${input.eventTitle} · ${input.subjectDate}`;
}

export function ticketEmailHtml(input: TicketEmailInput): string {
  const count = input.tickets.length;
  const first = (input.buyerName || "").trim().split(/\s+/)[0] || "";
  const greeting = first ? `Vos billets sont prêts, ${escapeHtml(first)}.` : "Vos billets sont prêts.";
  const poster = input.posterUrl
    ? `<img src="${escapeHtml(input.posterUrl)}" width="120" height="150" alt="Affiche de ${escapeHtml(input.eventTitle)}" class="poster" style="display:block;width:120px;height:150px;border-radius:10px;border:0;background:#F5F6FB;">`
    : "";
  let lastGroup: string | undefined;
  const lines = input.lines.map((line) =>
    (line.group && line.group !== lastGroup && (lastGroup = line.group)
      ? `<tr><td colspan="2" class="ink" style="padding:12px 0 2px;font:700 12px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.04em;text-transform:uppercase;color:#3D3FE2;">${escapeHtml(line.group)}</td></tr>`
      : "") +
    `<tr><td class="ink" style="padding:8px 0;font:500 14px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">${escapeHtml(line.label)}</td><td class="ink" align="right" style="padding:8px 0;font:600 14px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#03061E;white-space:nowrap;">${formatTicketMoney(line.amount, input.currency)}</td></tr>`,
  ).join("");
  const payRows = input.hidePayment ? "" : `
    <tr><td class="mute" style="padding:6px 0;font:500 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">Payé par</td><td class="ink" align="right" style="padding:6px 0;font:600 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">${escapeHtml(input.paidBy || "")}</td></tr>
    ${input.paidAt ? `<tr><td class="mute" style="padding:6px 0;font:500 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">Le</td><td class="ink" align="right" style="padding:6px 0;font:600 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">${escapeHtml(input.paidAt)}</td></tr>` : ""}
    ${input.paymentRef ? `<tr><td class="mute" style="padding:6px 0;font:500 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">Réf. paiement</td><td class="ink" align="right" style="padding:6px 0;font:600 13px/1.4 'JetBrains Mono',Menlo,Consolas,monospace;color:#03061E;">${escapeHtml(input.paymentRef)}</td></tr>` : ""}`;

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(ticketEmailSubject(input))}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Inter+Tight:wght@700;800&family=JetBrains+Mono:wght@600&display=swap" rel="stylesheet">
<style>
body{margin:0!important;padding:0!important;width:100%!important;}
table{border-collapse:collapse;}
@media only screen and (max-width:620px){
  .wrap{width:100%!important;}
  .px{padding-left:18px!important;padding-right:18px!important;}
  .hero{padding:24px 20px 26px!important;}
  .h1{font-size:25px!important;}
  .stack{display:block!important;width:100%!important;max-width:100%!important;box-sizing:border-box!important;}
  /* Stacked ticket cells: a width:100% cell plus its own padding is wider than the card (content-box),
     so the card spilled ~34px past the column. Padding moves to an inner cell on mobile instead. */
  .tkhd,.tkbody,.qrcell{padding:0!important;}
  .tkin-hd{padding:18px 16px 18px 18px!important;}
  .tkin-body{padding:15px 16px 12px 18px!important;}
  .tkin-qr{padding:16px 10px 14px!important;}
  .qrcell{border-left:0!important;border-top:1px dashed #E4E6F0!important;}
  .tkhd{background-image:url('${TICKET_DOME_MOBILE}')!important;background-size:100% auto!important;}
  .qr{width:210px!important;height:210px!important;}
  .poster{width:96px!important;height:120px!important;}
}
@media (prefers-color-scheme:dark){
  .page{background:#0B0D1C!important;}
  .panel{background:#14172B!important;}
  .card{background:#14172B!important;}
  .ink{color:#F2F3F8!important;}
  .mute{color:#9A9DB4!important;}
}
[data-ogsc] .ink{color:#F2F3F8!important;}
[data-ogsc] .mute{color:#9A9DB4!important;}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#EEF0F6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(`${count} ${count > 1 ? "billets" : "billet"} pour ${input.eventTitle} · ${input.whenShort}. Un QR par personne à l’entrée.`)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="page" bgcolor="#EEF0F6" style="background:#EEF0F6;">
<tr><td align="center" style="padding:20px 10px 32px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="wrap panel" bgcolor="#FFFFFF" style="width:600px;max-width:600px;background:#FFFFFF;border-radius:16px;">
<tr><td class="hero" bgcolor="#3D3FE2" style="background:#3D3FE2;padding:28px 32px 30px;">
  <img src="${TICKET_EMAIL_LOGO}" width="105" height="24" alt="Temba" style="display:block;width:105px;height:24px;border:0;">
  <p style="margin:26px 0 0;font:700 12px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#D9DAFB;">Paiement confirmé${input.paidBy && !input.hidePayment ? ` · ${escapeHtml(input.paidBy.split("·")[0].trim())}` : ""}</p>
  <h1 class="h1" style="margin:8px 0 0;font:800 30px/1.15 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">${greeting}</h1>
  <p style="margin:10px 0 0;font:500 15px/1.55 'Inter',Helvetica,Arial,sans-serif;color:#E4E5FC;">${count} ${count > 1 ? "billets" : "billet"} pour ${escapeHtml(input.eventTitle)}. Un QR par personne, à présenter à l’entrée.</p>
</td></tr>
<tr><td class="px" style="padding:26px 32px 8px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td width="120" valign="top" style="width:120px;">${poster}</td>
    <td width="18"></td>
    <td valign="top">
      <p style="margin:2px 0 0;font:700 13.5px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#3D3FE2;">${escapeHtml(input.whenLong)}</p>
      <p class="ink" style="margin:6px 0 0;font:800 21px/1.2 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#03061E;">${escapeHtml(input.eventTitle)}</p>
      <p style="margin:6px 0 0;font:500 13px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">${escapeHtml(input.timezoneLabel)}</p>
      <p class="ink" style="margin:12px 0 0;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#3A3D55;">${escapeHtml(input.venueLine)}<br><a href="${escapeHtml(input.mapsUrl)}" style="color:#3D3FE2;font-weight:600;text-decoration:none;">${icon(IC_MAP_PIN, 15, 4, -2)}Itinéraire →</a></p>
    </td>
  </tr></table>
</td></tr>
<tr><td class="px" style="padding:18px 32px 6px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td align="center" bgcolor="#3D3FE2" style="background:#3D3FE2;border-radius:10px;">
      <a href="${escapeHtml(input.ticketsUrl)}" style="display:block;padding:14px 18px;font:700 15px/1.2 'Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;text-decoration:none;">${icon(IC_TICKET, 18, 8, -4)}Voir mes billets sur tembas.com</a>
    </td>
  </tr></table>
  ${input.guestHint ? `<p style="margin:10px 0 0;font:500 12.5px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;text-align:center;">Sans compte ? Entrez le numéro ou l’e-mail de la commande sur tembas.com/find-tickets.</p>` : ""}
</td></tr>
<tr><td class="px" style="padding:26px 32px 12px;">
  <p class="ink" style="margin:0;font:800 18px/1.3 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#03061E;">Vos ${count} ${count > 1 ? "billets" : "billet"}</p>
  <p style="margin:4px 0 0;font:500 13.5px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">Ils sont aussi en PDF joint à cet e-mail (une page par billet, à imprimer ou à garder sur le téléphone), sur tembas.com et dans l’appli Temba.</p>
</td></tr>
${input.tickets.map((ticket, index) => ticketBlock(input, ticket, index)).join("")}
<tr><td class="px" style="padding:10px 32px 8px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F5F6FB" style="background:#F5F6FB;border-radius:12px;">
    <tr><td style="padding:18px 20px 8px;">
      <p class="ink" style="margin:0 0 12px;font:700 15px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">Le jour J</p>
      <p class="ink" style="margin:0 0 10px;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#3A3D55;">${icon(IC_CLOCK, 18, 8, -4)}Arrivez 30 minutes avant le début.</p>
      <p class="ink" style="margin:0 0 10px;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#3A3D55;">${icon(IC_SUN, 18, 8, -4)}Montez la luminosité de l’écran au moment du scan.</p>
      <p class="ink" style="margin:0 0 10px;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#3A3D55;">${icon(IC_USERS, 18, 8, -4)}Vous venez à plusieurs ? Chaque personne présente son propre QR.</p>
    </td></tr>
  </table>
</td></tr>
<tr><td class="px" style="padding:22px 32px 6px;">
  <p class="ink" style="margin:0 0 6px;font:800 18px/1.3 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#03061E;">Récapitulatif</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    ${lines}
    <tr><td class="ink" style="padding:12px 0 10px;border-top:1px solid #E4E6F0;font:700 15px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">Total payé</td>
        <td class="ink" align="right" style="padding:12px 0 10px;border-top:1px solid #E4E6F0;font:800 18px/1.3 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#03061E;">${formatTicketMoney(input.total, input.currency)}</td></tr>
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #E4E6F0;">
    ${payRows}
    <tr><td style="padding:6px 0;font:500 13px/1.4 'Inter',Helvetica,Arial,sans-serif;color:#6B6F86;">Commande</td><td align="right" style="padding:6px 0;font:600 13px/1.4 'JetBrains Mono',Menlo,Consolas,monospace;color:#03061E;">${escapeHtml(input.orderRef)}</td></tr>
  </table>
</td></tr>
<tr><td class="px" style="padding:24px 32px 8px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#03061E" style="background:#03061E;border-radius:14px;">
    <tr><td style="padding:22px;">
      <p style="margin:0;font:700 11px/1.3 'Inter',Helvetica,Arial,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#F6B84A;">L’appli Temba</p>
      <p style="margin:8px 0 0;font:800 19px/1.25 'Inter Tight','Inter',Helvetica,Arial,sans-serif;color:#FFFFFF;">Vos billets dans la poche</p>
      <p style="margin:8px 0 16px;font:500 14px/1.5 'Inter',Helvetica,Arial,sans-serif;color:#C9CBDA;">Connectez-vous avec le numéro ou l’e-mail de cette commande pour retrouver vos billets dans l’appli, sur Android et iPhone.</p>
      <a href="https://apps.apple.com/us/app/temba/id6748848506" style="display:inline-block;margin:0 8px 8px 0;padding:9px 16px;background:#FFFFFF;border-radius:10px;text-decoration:none;color:#03061E;font:700 15px/1.25 'Inter',Helvetica,Arial,sans-serif;">${icon(SI_APPLE, 18, 8, -3)}App Store</a>
      <a href="https://play.google.com/store/apps/details?id=app.rork.temba" style="display:inline-block;margin:0 0 8px;padding:9px 16px;background:#FFFFFF;border-radius:10px;text-decoration:none;color:#03061E;font:700 15px/1.25 'Inter',Helvetica,Arial,sans-serif;">${icon(SI_GOOGLE_PLAY, 18, 8, -3)}Google Play</a>
    </td></tr>
  </table>
</td></tr>
<tr><td class="px" style="padding:20px 32px 28px;">
  <p class="ink" style="margin:0;font:700 15px/1.3 'Inter',Helvetica,Arial,sans-serif;color:#03061E;">Une question sur votre commande ?</p>
  <p style="margin:6px 0 0;font:500 14px/1.55 'Inter',Helvetica,Arial,sans-serif;color:#3A3D55;">Écrivez-nous sur WhatsApp au <a href="https://wa.me/22674750815" style="color:#3D3FE2;font-weight:700;text-decoration:none;white-space:nowrap;">${icon(SI_WHATSAPP, 16, 4, -3)}+226 74 75 08 15</a>, 7j/7, ou à <a href="mailto:support@tembas.com" style="color:#3D3FE2;font-weight:700;text-decoration:none;white-space:nowrap;">${icon(IC_ENVELOPE, 16, 4, -3)}support@tembas.com</a>. Donnez le numéro de commande <span style="font-family:Menlo,Consolas,monospace;font-weight:600;">${escapeHtml(input.orderRef)}</span>.</p>
</td></tr>
</table>
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="wrap" style="width:600px;max-width:600px;">
<tr><td style="padding:22px 32px 0;text-align:center;font-family:${FONT};">
  <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#6B6F86;">
    Temba · EZSTAY LLC · Ouagadougou<br>
    support@tembas.com · +226 74 75 08 15
  </p>
  <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#6B6F86;">
    <a href="https://tembas.com" style="color:#6B6F86;text-decoration:underline;">tembas.com</a> ·
    <a href="https://tembas.com/terms" style="color:#6B6F86;text-decoration:underline;">Conditions</a> ·
    <a href="https://tembas.com/privacy" style="color:#6B6F86;text-decoration:underline;">Confidentialité</a>
  </p>
  <p style="margin:0;font-size:11px;color:#6B6F86;">
    Message transactionnel. Vous le recevez parce qu’un compte ou un billet Temba est lié à cette adresse.
  </p>
</td></tr></table>
</td></tr></table>
</body>
</html>`;
}

export interface ResendAttachment {
  filename: string;
  content: string;
  content_id?: string;
}

export async function sendResendEmail(opts: {
  to: string;
  subject: string;
  html: string;
  attachments?: ResendAttachment[];
}): Promise<void> {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) throw new Error("RESEND_API_KEY missing");

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      ...(opts.attachments?.length
        ? {
            attachments: opts.attachments.map((file) => ({
              filename: file.filename,
              content: file.content,
              ...(file.content_id ? { content_id: file.content_id } : {}),
            })),
          }
        : {}),
    }),
  });

  if (!res.ok) {
    const errorData = await res.text();
    throw new Error(`Resend ${res.status}: ${errorData}`);
  }
}
