// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "jsr:@std/assert@1";
import { WhatsAppApiError } from "../_shared/whatsappCloud.ts";
import { runPromo } from "./handler.ts";

const EVENT_ID = "dcb5a05e-3542-47f5-931a-24bf526260be";

function db(tables: Record<string, any[]>) {
  const from = (table: string) => {
    const rows = (tables[table] ||= []);
    const filters: ((r: any) => boolean)[] = [];
    let patch: any = null;
    let lim = Infinity;
    let off = 0;
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) hit.forEach((r) => Object.assign(r, patch));
      return { data: hit.slice(off, off + lim).map((r) => ({ ...r })), error: null };
    };
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), chain),
      is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), chain),
      not: (c: string, _op: string, v: any) => (filters.push((r) => (r[c] ?? null) !== v), chain),
      order: () => chain,
      limit: (n: number) => ((lim = n), chain),
      range: (a: number, b: number) => ((off = a), (lim = b - a + 1), chain),
      maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      insert: (p: any) => {
        if (table === "whatsapp_messages" && rows.some((r) => r.kind === "promo" && r.campaign === p.campaign && r.phone === p.phone)) {
          return Promise.resolve({ error: { code: "23505" } });
        }
        rows.push({ updated_at: new Date().toISOString(), ...p });
        return Promise.resolve({ error: null });
      },
      update: (p: any) => ((patch = p), chain),
    };
    return chain;
  };
  return { from, tables };
}

function fixture() {
  return {
    events: <any[]>[{ id: EVENT_ID, slug: "festival-de-la-zone-1-5e-edition-6a79a2b6", title: "Festival de la Zone 1 – 5e édition", city: "Ouagadougou", date: "2026-12-19", status: "PUBLISHED", country_code: "BF" }],
    whatsapp_marketing_contacts: <any[]>[
      { id: "c1", phone: "+22674750815", country: "BF", opted_in_at: "2026-12-16", opted_out_at: null },
      { id: "c2", phone: "+22670000001", country: "BF", opted_in_at: "2026-12-16", opted_out_at: null },
      { id: "c3", phone: "+22670000002", country: "BF", opted_in_at: "2026-12-16", opted_out_at: "2026-12-16" },
      { id: "c4", phone: "+22507000000", country: "CI", opted_in_at: "2026-12-16", opted_out_at: null },
    ],
    whatsapp_messages: [] as any[],
  };
}

const base = (tables: any, extra: Partial<Parameters<typeof runPromo>[1]> = {}) => ({
  db: db(tables),
  gate: { enabled: false, allowlist: ["+22674750815"] },
  templateName: "temba_promo_evenement_v2",
  templateStatus: () => Promise.resolve("APPROVED"),
  send: () => Promise.resolve("wamid.TEST"),
  sleep: () => Promise.resolve(),
  today: "2026-12-16",
  ...extra,
});

Deno.test("dry run (default): counts, variables, exact button URL, nothing sent or written", async () => {
  const t = fixture();
  let sends = 0;
  const r = await runPromo({ event_id: EVENT_ID }, base(t, { send: () => (sends++, Promise.resolve("x")) }));
  assertEquals(r.status, 200);
  assertEquals(r.body.dry_run, true);
  assertEquals(r.body.variables, { "1": "Festival de la Zone 1 – 5e édition", "2": "Ouagadougou", "3": "19 décembre 2026" });
  assertEquals(r.body.button_url, "https://tembas.com/e/festival-de-la-zone-1-5e-edition-6a79a2b6?utm_source=whatsapp&utm_medium=promo&utm_campaign=festival-de-la-zone-1-5e-edition-6a79a2b6");
  const a: any = r.body.audience;
  assertEquals([a.opted_in_country, a.pending, a.blocked_by_send_gate, a.this_batch], [2, 2, 1, 1]); // opted-out and CI excluded
  assertEquals(sends, 0);
  assertEquals(t.whatsapp_messages.length, 0);
});

Deno.test("send: only allowlisted, logged, never twice for the same event", async () => {
  const t = fixture();
  const sentTo: string[] = [];
  const deps = base(t, { send: (b: any) => (sentTo.push(b.to), Promise.resolve("wamid." + b.to)) });
  const r = await runPromo({ event_id: EVENT_ID, dry_run: false }, deps);
  assertEquals((r.body.result as any).sent, 1);
  assertEquals(sentTo, ["22674750815"]);
  assertEquals(t.whatsapp_messages[0].kind, "promo");
  assertEquals(t.whatsapp_messages[0].campaign, "event:" + EVENT_ID);
  assertEquals(t.whatsapp_messages[0].status, "accepted");
  assertEquals(t.whatsapp_messages[0].wa_message_id, "wamid.22674750815");
  const again = await runPromo({ event_id: EVENT_ID, dry_run: false }, deps);
  assertEquals((again.body.result as any).sent, 0);
  assertEquals(sentTo.length, 1);
});

Deno.test("refuses to send when the template is not APPROVED (dry run still answers)", async () => {
  const t = fixture();
  const r = await runPromo({ event_id: EVENT_ID, dry_run: false }, base(t, { templateStatus: () => Promise.resolve("PENDING") }));
  assertEquals(r.status, 409);
  assertEquals(t.whatsapp_messages.length, 0);
  const d = await runPromo({ event_id: EVENT_ID }, base(t, { templateStatus: () => Promise.resolve("PENDING") }));
  assertEquals(d.status, 200);
});

Deno.test("send gate off with empty allowlist: nobody", async () => {
  const t = fixture();
  const r = await runPromo({ event_id: EVENT_ID, dry_run: false }, base(t, { gate: { enabled: false, allowlist: [] } }));
  assertEquals((r.body.result as any).sent, 0);
  assertEquals(t.whatsapp_messages.length, 0);
});

Deno.test("Meta 131050 marks the contact opted out; a failed send can be retried", async () => {
  const t = fixture();
  const err = new WhatsAppApiError("send: HTTP 400 · code 131050", 400, 131050);
  const r = await runPromo({ event_id: EVENT_ID, dry_run: false }, base(t, { send: () => Promise.reject(err) }));
  assertEquals((r.body.result as any).opted_out, 1);
  assertEquals(t.whatsapp_marketing_contacts[0].opt_out_reason, "meta_131050");
  assertEquals(t.whatsapp_messages[0].status, "failed");
  // Re-opted in later: the failed row is reused, not duplicated.
  t.whatsapp_marketing_contacts[0].opted_out_at = null;
  const r2 = await runPromo({ event_id: EVENT_ID, dry_run: false }, base(t));
  assertEquals((r2.body.result as any).sent, 1);
  assertEquals(t.whatsapp_messages.length, 1);
  assertEquals(t.whatsapp_messages[0].status, "accepted");
});

Deno.test("past, unpublished or unknown events are refused", async () => {
  const t = fixture();
  assertEquals((await runPromo({ event_id: EVENT_ID }, base(t, { today: "2026-12-20" }))).status, 409);
  t.events[0].status = "DRAFT";
  assertEquals((await runPromo({ event_id: EVENT_ID }, base(t))).status, 409);
  assertEquals((await runPromo({ event_id: "nope" }, base(t))).status, 400);
  assertEquals((await runPromo({ event_id: "00000000-0000-4000-8000-000000000000" }, base(t))).status, 404);
});

Deno.test("test_phone: with the gate open, only that number is sent", async () => {
  const t = fixture();
  const sentTo: string[] = [];
  const r = await runPromo({ event_id: EVENT_ID, dry_run: false, test_phone: "+226 74 75 08 15" }, base(t, {
    gate: { enabled: true, allowlist: [] },
    send: (b: any) => (sentTo.push(b.to), Promise.resolve("wamid.x")),
  }));
  assertEquals(sentTo, ["22674750815"]);
  assertEquals((r.body.audience as any).pending, 1);
  const open = await runPromo({ event_id: EVENT_ID }, base(t, { gate: { enabled: true, allowlist: [] } }));
  assertEquals((open.body.audience as any).this_batch, 1); // c2 only; c1 already sent
  assertEquals((await runPromo({ event_id: EVENT_ID, test_phone: "abc" }, base(t))).status, 400);
});

Deno.test("a claim stuck in queued is retried after 10 minutes, not before", async () => {
  const t = fixture();
  t.whatsapp_messages.push({ kind: "promo", campaign: "event:" + EVENT_ID, phone: "+22674750815", status: "queued", updated_at: "2026-12-16T10:00:00.000Z" });
  const sentTo: string[] = [];
  const deps = (nowMs: number) => base(t, { nowMs, send: (b: any) => (sentTo.push(b.to), Promise.resolve("wamid.q")) });
  await runPromo({ event_id: EVENT_ID, dry_run: false }, deps(Date.parse("2026-12-16T10:05:00.000Z")));
  assertEquals(sentTo.length, 0);
  await runPromo({ event_id: EVENT_ID, dry_run: false }, deps(Date.parse("2026-12-16T10:11:00.000Z")));
  assertEquals(sentTo, ["22674750815"]);
  assertEquals(t.whatsapp_messages.length, 1);
  assertEquals(t.whatsapp_messages[0].status, "accepted");
});

Deno.test("audience is read past 1000 rows (paged)", async () => {
  const t = fixture();
  for (let i = 0; i < 2500; i++) t.whatsapp_marketing_contacts.push({ id: "x" + i, phone: "+2267" + String(1000000 + i), country: "BF", opted_in_at: "2026-12-16", opted_out_at: null });
  const r = await runPromo({ event_id: EVENT_ID }, base(t, { gate: { enabled: true, allowlist: [] } }));
  assertEquals((r.body.audience as any).opted_in_country, 2502);
  assertEquals((r.body.audience as any).this_batch, 300);
});
