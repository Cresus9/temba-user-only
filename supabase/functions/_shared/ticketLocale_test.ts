import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  fcfa,
  formatTicketMoney,
  ticketTimezoneLabel,
  ticketTimezoneShortName,
} from "./ticketLocale.ts";
import { ticketEmailHtml, type TicketEmailInput } from "./email.ts";

function legacyFcfa(amount: number) {
  const n = Math.round(Number(amount) || 0);
  const formatted = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })
    .format(n)
    .replace(/[\u00a0\u202f]/g, "\u202f");
  return `${formatted}\u00a0FCFA`;
}

Deno.test("XOF and missing currency keep the exact FCFA format", () => {
  for (const amount of [0, 2000, 5000, 12500, 1000000]) {
    assertEquals(formatTicketMoney(amount, "XOF"), legacyFcfa(amount));
    assertEquals(formatTicketMoney(amount, null), legacyFcfa(amount));
    assertEquals(formatTicketMoney(amount, undefined), legacyFcfa(amount));
    assertEquals(fcfa(amount), legacyFcfa(amount));
  }
  assertEquals(formatTicketMoney(2000, "xof"), "2\u202f000\u00a0FCFA");
});

Deno.test("USD and EUR keep cents", () => {
  assertEquals(formatTicketMoney(200, "USD"), "$200.00");
  assertEquals(formatTicketMoney(19.99, "USD"), "$19.99");
  assertEquals(formatTicketMoney(1250, "usd"), "$1,250.00");
  assertEquals(formatTicketMoney(19.99, "EUR"), "€19.99");
});

Deno.test("timezone labels", () => {
  assertEquals(ticketTimezoneLabel("Africa/Ouagadougou"), "Heure de Ouagadougou");
  assertEquals(ticketTimezoneLabel(null), "Heure de Ouagadougou");
  assertEquals(ticketTimezoneLabel("Africa/Abidjan"), "Heure de Ouagadougou");
  assertEquals(ticketTimezoneLabel("America/New_York"), "Heure de New York (ET)");
  assertEquals(ticketTimezoneShortName("America/New_York"), "New York");
  assertEquals(ticketTimezoneShortName("Africa/Ouagadougou"), "Ouagadougou");
});

const base: TicketEmailInput = {
  buyerName: "Awa",
  eventTitle: "Concert test",
  whenLong: "samedi 27 décembre 2026 · 21:00",
  whenShort: "sam 27 déc · 21:00",
  dateLabel: "sam 27 déc",
  timeLabel: "21:00",
  subjectDate: "sam 27 déc",
  timezoneLabel: "Heure de Ouagadougou",
  venueLine: "Lieu · Ville",
  mapsUrl: "https://maps.example",
  tickets: [{ id: "t1", name: "Standard", price: 2000, qrSrc: "cid:qr", qrAlt: "QR", number: "T1" }],
  lines: [{ label: "1 × Standard", amount: 2000 }],
  total: 2000,
  orderRef: "ORDER",
  ticketsUrl: "https://tembas.com",
  guestHint: false,
  hidePayment: false,
};

Deno.test("ticket email renders FCFA for XOF and $ for USD", () => {
  const xof = ticketEmailHtml(base);
  assertEquals(xof.includes(legacyFcfa(2000)), true);
  assertEquals(xof.includes("$"), false);
  const usd = ticketEmailHtml({
    ...base,
    currency: "USD",
    timezoneLabel: ticketTimezoneLabel("America/New_York"),
    tickets: [{ ...base.tickets[0], price: 19.99 }],
    lines: [{ label: "1 × Standard", amount: 19.99 }],
    total: 19.99,
  });
  assertEquals(usd.includes("$19.99"), true);
  assertEquals(usd.includes("FCFA"), false);
  assertEquals(usd.includes("Heure de New York (ET)"), true);
});
