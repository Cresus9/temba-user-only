// deno test supabase/functions/_shared/ticketDelivery_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { deliverPaidOrderTickets } from "./ticketDelivery.ts";

type Rows = Record<string, any>;

function fakeDb(rows: Rows) {
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }),
    };
    return chain;
  };
  return { from };
}

const completed = {
  id: "ord1",
  user_id: "u1",
  status: "COMPLETED",
  guest_email: null as string | null,
};

function harness(rows: Rows) {
  const calls: string[] = [];
  const run = (extra: Rows = {}) => deliverPaidOrderTickets(fakeDb({ ...rows, ...extra }), "pay1", {
    sendEmail: async () => { calls.push("email"); },
    sendWhatsApp: async () => { calls.push("whatsapp"); return { status: "sent" }; },
    readAuthEmail: async () => rows.authEmail ?? null,
  });
  return { calls, run };
}

Deno.test("account with a real email: email only", async () => {
  const { calls, run } = harness({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    orders: completed,
    profiles: { email: "awa@example.com" },
    guest_orders: { email: null },
  });
  assertEquals(await run(), { channel: "email" });
  assertEquals(calls, ["email"]);
});

Deno.test("phone-only account: whatsapp only", async () => {
  const { calls, run } = harness({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    orders: completed,
    profiles: { email: "22675000000@temba.temp" },
    guest_orders: null,
    authEmail: "22675000000@temba.temp",
  });
  assertEquals(await run(), { channel: "whatsapp" });
  assertEquals(calls, ["whatsapp"]);
});

Deno.test("guest with a real email: email only", async () => {
  const { calls, run } = harness({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    orders: { ...completed, user_id: null, guest_email: "invite@example.com" },
    guest_orders: { email: "invite@example.com" },
  });
  assertEquals(await run(), { channel: "email" });
  assertEquals(calls, ["email"]);
});

Deno.test("guest without an email: whatsapp only, even if WhatsApp later fails", async () => {
  const calls: string[] = [];
  const out = await deliverPaidOrderTickets(fakeDb({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000" } },
    orders: { ...completed, user_id: null, guest_email: null },
    guest_orders: { email: null },
  }), "pay1", {
    sendEmail: async () => { calls.push("email"); },
    sendWhatsApp: async () => { calls.push("whatsapp"); return { status: "failed", error: "131026" }; },
  });
  assertEquals(out, { channel: "whatsapp" });
  assertEquals(calls, ["whatsapp"]);
});

Deno.test("already-sent guards do not open the other channel", async () => {
  const emailFirst = harness({
    payments: { id: "pay1", order_id: "ord1", metadata: { phone: "22672000000", ticket_email_sent_at: "2026-12-01T00:00:00Z" } },
    orders: { ...completed, user_id: null },
    guest_orders: null,
  });
  assertEquals(await emailFirst.run(), { channel: "skipped", reason: "email_already_sent" });
  assertEquals(emailFirst.calls, []);

  const waFirst = harness({
    payments: { id: "pay1", order_id: "ord1", metadata: {} },
    orders: completed,
    profiles: { email: "awa@example.com" },
    whatsapp_messages: { status: "accepted" },
  });
  assertEquals(await waFirst.run(), { channel: "skipped", reason: "whatsapp_already_sent" });
  assertEquals(waFirst.calls, []);
});

Deno.test("auth is read once and that decision is what the sender receives", async () => {
  let lookups = 0;
  let seen: { channel: string; authEmail: string | null } | null = null;
  const out = await deliverPaidOrderTickets(fakeDb({
    payments: { id: "pay1", order_id: "ord1", metadata: {} },
    orders: completed,
    profiles: { email: null },
  }), "pay1", {
    readAuthEmail: async () => {
      lookups += 1;
      return "awa@example.com";
    },
    sendEmail: async (_db, _id, decision) => { seen = decision; },
    sendWhatsApp: async () => { throw new Error("whatsapp should not run"); },
  });
  assertEquals(out, { channel: "email" });
  assertEquals(lookups, 1);
  assertEquals(seen, { channel: "email", authEmail: "awa@example.com" });
});

Deno.test("a sender throw stays inside delivery", async () => {
  const out = await deliverPaidOrderTickets(fakeDb({
    payments: { id: "pay1", order_id: "ord1", metadata: {} },
    orders: completed,
    profiles: { email: "awa@example.com" },
  }), "pay1", {
    sendEmail: async () => { throw new Error("resend down"); },
    sendWhatsApp: async () => { throw new Error("should not run"); },
  });
  assertEquals(out.channel, "skipped");
});
