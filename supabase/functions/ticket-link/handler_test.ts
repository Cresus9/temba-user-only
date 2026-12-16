// deno-lint-ignore-file no-explicit-any
// deno test --node-modules-dir=none supabase/functions/ticket-link/handler_test.ts
import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { claimTicketLink, contactsMatch, viewTicketLink } from "./handler.ts";
import { getOrCreateTicketLink, hashLinkToken, newLinkToken } from "../_shared/ticketLinks.ts";
import { ticketsPathFor } from "../_shared/whatsappTicketData.ts";
import { fakeDb } from "../_shared/fakeDb_test_helper.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const T3 = "33333333-3333-4333-8333-333333333333";

async function world(over: { order?: any; tickets?: any[]; link?: any; transfers?: any[]; guest?: any } = {}) {
  const token = newLinkToken();
  const db = fakeDb({
    ticket_links: [{ id: "l1", order_id: "o1", token, token_hash: await hashLinkToken(token), revoked_at: null, expires_at: null, open_count: 0, ...over.link }],
    orders: [{ id: "o1aaaaaa-0000", user_id: null, event_id: "e1", event_date_id: null, status: "COMPLETED", guest_email: "awa@example.com", ...over.order }],
    tickets: over.tickets ?? [
      { id: T1, order_id: "o1", status: "VALID", user_id: null, ticket_type_id: "tt1", created_at: "1" },
      { id: T2, order_id: "o1", status: "USED", user_id: null, ticket_type_id: "tt1", created_at: "2", scanned_at: "x" },
    ],
    events: [{ id: "e1", title: "Festival de la Zone 1", date: "2026-12-19", time: "18:00", venue: "Lycée", city: "Ouagadougou", image_url: "https://x/y.jpg" }],
    ticket_types: [{ id: "tt1", name: "Pass", price: 0 }],
    event_dates: [],
    ticket_transfers: over.transfers ?? [],
    guest_orders: [{ order_id: "o1", name: "Awa Traoré", email: "awa@example.com", phone: "70 12 34 56", ...over.guest }],
    profiles: [
      { user_id: "u-match", email: "other@example.com", phone: "+22670123456", name: "Awa" },
      { user_id: "u-other", email: "zz@example.com", phone: "+22679999999", name: "Zed" },
    ],
  });
  // orders.id must equal ticket_links.order_id / tickets.order_id
  db.tables.orders[0].id = "o1";
  return { db, token };
}

Deno.test("token: 43 url-safe chars, sha256 hex hash", async () => {
  const t = newLinkToken();
  assertMatch(t, /^[A-Za-z0-9_-]{43}$/);
  assertMatch(await hashLinkToken(t), /^[0-9a-f]{64}$/);
});

Deno.test("unknown, malformed, revoked and expired links all give the same generic answer", async () => {
  const { db } = await world();
  assertEquals(await viewTicketLink(db, "nope", null), { found: false });
  assertEquals(await viewTicketLink(db, newLinkToken(), null), { found: false });
  const r = await world({ link: { revoked_at: "2026-01-01" } });
  assertEquals(await viewTicketLink(r.db, r.token, null), { found: false });
  const e = await world({ link: { expires_at: "2000-01-01T00:00:00Z" } });
  assertEquals(await viewTicketLink(e.db, e.token, null), { found: false });
  const p = await world({ order: { status: "AWAITING_PAYMENT" } });
  assertEquals(await viewTicketLink(p.db, p.token, null), { found: false });
});

Deno.test("guest view: QR id only for valid tickets, no contact data, open counted", async () => {
  const { db, token } = await world();
  const out: any = await viewTicketLink(db, token, null);
  assertEquals(out.found, true);
  assertEquals(out.viewer, "anonymous");
  assertEquals(out.claimable, true);
  assertEquals(out.holder, "Awa");
  assertEquals(out.tickets.map((t: any) => [t.state, t.id]), [["valid", T1], ["scanned", null]]);
  const text = JSON.stringify(out);
  for (const secret of ["awa@example.com", "70 12 34 56", "Traoré", T2]) assertEquals(text.includes(secret), false);
  assertEquals(db.tables.ticket_links[0].open_count, 1);
});

Deno.test("transferred ticket shows its state, no QR; cancelled order cancels every ticket", async () => {
  const { db, token } = await world({
    order: { user_id: "u-owner" },
    tickets: [
      { id: T1, order_id: "o1", status: "VALID", user_id: "u-owner", ticket_type_id: "tt1", created_at: "1" },
      { id: T3, order_id: "o1", status: "VALID", user_id: "u-friend", ticket_type_id: "tt1", created_at: "2" },
    ],
    transfers: [{ ticket_id: T3, status: "COMPLETED" }],
  });
  const out: any = await viewTicketLink(db, token, null);
  assertEquals(out.tickets.map((t: any) => [t.state, t.id]), [["valid", T1], ["transferred", null]]);
  assertEquals(out.claimable, false);

  const c = await world({ order: { status: "CANCELLED" } });
  const cancelled: any = await viewTicketLink(c.db, c.token, null);
  assertEquals(cancelled.orderCancelled, true);
  assertEquals(cancelled.tickets.every((t: any) => t.state === "cancelled" && t.id === null), true);
});

Deno.test("viewer kinds: owner, other account with matching or different contacts", async () => {
  const o = await world({ order: { user_id: "u-owner" } });
  assertEquals((await viewTicketLink(o.db, o.token, { id: "u-owner" }) as any).viewer, "owner");
  const g = await world();
  const match: any = await viewTicketLink(g.db, g.token, { id: "u-match", email: null, phone: null });
  assertEquals([match.viewer, match.claim], ["other_account", "match"]);
  const other: any = await viewTicketLink(g.db, g.token, { id: "u-other", email: "zz@example.com" });
  assertEquals([other.viewer, other.claim], ["other_account", "mismatch"]);
});

Deno.test("claim: needs login, needs matching phone or e-mail, never steals an owned order", async () => {
  const g = await world();
  assertEquals(await claimTicketLink(g.db, g.token, null), { result: "unauthenticated" });
  assertEquals(await claimTicketLink(g.db, g.token, { id: "u-other", email: "zz@example.com" }), { result: "mismatch" });
  assertEquals(g.db.tables.orders[0].user_id, null);
  assertEquals(await claimTicketLink(g.db, g.token, { id: "u-match" }), { result: "claimed", count: 2 });
  assertEquals(g.db.tables.orders[0].user_id, "u-match");
  assertEquals(g.db.tables.tickets.every((t: any) => t.user_id === "u-match"), true);
  assertEquals(await claimTicketLink(g.db, g.token, { id: "u-match" }), { result: "already_owner" });
  assertEquals(await claimTicketLink(g.db, g.token, { id: "u-other" }), { result: "not_claimable" });
  // e-mail match from the auth user works too
  const e = await world();
  assertEquals((await claimTicketLink(e.db, e.token, { id: "u-other", email: "AWA@example.com" })).result, "claimed");
});

Deno.test("contactsMatch ignores placeholder e-mails and normalizes phones", () => {
  assertEquals(contactsMatch({ emails: ["x@temba.temp"], phones: [] }, { emails: ["x@temba.temp"], phones: [] }), false);
  assertEquals(contactsMatch({ emails: [], phones: ["0022670123456"] }, { emails: [], phones: ["70123456"] }), true);
  assertEquals(contactsMatch({ emails: [], phones: [null] }, { emails: [null], phones: [null] }), false);
});

Deno.test("get-or-create: one active link per order, reused on resend, ticketsPath t/<token>", async () => {
  const db = fakeDb({ ticket_links: [] });
  const a = await getOrCreateTicketLink(db, "o9");
  const b = await getOrCreateTicketLink(db, "o9");
  assertEquals(a, b);
  assertEquals(db.tables.ticket_links.length, 1);
  assertEquals(db.tables.ticket_links[0].token_hash, await hashLinkToken(a!));
  assertEquals(await ticketsPathFor(db, { id: "o9" }), "t/" + a);
  assertEquals(("t/" + a).length <= 100, true);
});

Deno.test("get-or-create failure falls back to the old suffix, never throws", async () => {
  const db = fakeDb({}, { failTable: "ticket_links" });
  assertEquals(await getOrCreateTicketLink(db, "o9"), null);
  assertEquals(await ticketsPathFor(db, { id: "o9", user_id: null }), "find-tickets");
  assertEquals(await ticketsPathFor(db, { id: "o9", user_id: "u" }), "profile/my-tickets");
});
