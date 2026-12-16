import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { buildPromoTemplateBody, frenchDate, isOptOutKeyword, parseInboundOptOuts, parseLocalDate, promoButtonPath, promoVarsForEvent } from "./whatsappPromo.ts";
import { parseStatusUpdates } from "./whatsappWebhook.ts";

Deno.test("frenchDate reads the calendar day, no timezone shift", () => {
  assertEquals(frenchDate("2026-12-26"), "26 décembre 2026");
  assertEquals(frenchDate("2027-01-01"), "1er janvier 2027");
  assertEquals(frenchDate("2026-08-15T00:00:00+00:00"), "15 août 2026");
  assertEquals(frenchDate(null), null);
  assertEquals(parseLocalDate("2026-13-01"), null);
});

Deno.test("button opens the same event: e/<slug> with UTM, events/<id> without slug", () => {
  assertEquals(
    promoButtonPath({ id: "dcb5a05e-3542-47f5-931a-24bf526260be", slug: "festival-de-la-zone-1-5e-edition-6a79a2b6" }),
    "e/festival-de-la-zone-1-5e-edition-6a79a2b6?utm_source=whatsapp&utm_medium=promo&utm_campaign=festival-de-la-zone-1-5e-edition-6a79a2b6",
  );
  assertEquals(promoButtonPath({ id: "dcb5a05e-3542-47f5-931a-24bf526260be", slug: null }, false), "events/dcb5a05e-3542-47f5-931a-24bf526260be");
  assertEquals(promoButtonPath({ id: "dcb5a05e-3542-47f5-931a-24bf526260be", slug: "Bad Slug!" }, false), "events/dcb5a05e-3542-47f5-931a-24bf526260be");
  assertThrows(() => promoButtonPath({ id: "x", slug: "" }));
});

Deno.test("template body matches temba_promo_evenement_v2 (3 body vars, URL button, no header var)", () => {
  const vars = promoVarsForEvent({ id: "dcb5a05e-3542-47f5-931a-24bf526260be", slug: "fz1", title: "Festival de la Zone 1", city: "Ouagadougou", date: "2026-12-19" });
  const body: any = buildPromoTemplateBody("22674750815", vars);
  assertEquals(body.template.name, "temba_promo_evenement_v2");
  assertEquals(body.template.language.code, "fr");
  assertEquals(body.template.components.length, 2);
  assertEquals(body.template.components[0].parameters.map((p: any) => p.text), ["Festival de la Zone 1", "Ouagadougou", "19 décembre 2026"]);
  assertEquals(body.template.components[1].sub_type, "url");
  assertEquals(body.template.components[1].parameters[0].text, "e/fz1?utm_source=whatsapp&utm_medium=promo&utm_campaign=fz1");
});

Deno.test("long URL suffix is never truncated", () => {
  const slug = "a".repeat(90);
  const vars = promoVarsForEvent({ id: "dcb5a05e-3542-47f5-931a-24bf526260be", slug, title: "T", city: "C", date: "2026-12-19" });
  assertEquals(vars.buttonPath.endsWith("utm_campaign=" + slug), true);
});

Deno.test("opt-out keywords", () => {
  for (const w of ["STOP", "stop", "Stop.", " Arrêt ", "ARRET", "désabonner", "Désabonner !"]) assertEquals(isOptOutKeyword(w), true, w);
  for (const w of ["", "stop les billets svp", "bonjour", "arrêt de bus ?", null]) assertEquals(isOptOutKeyword(w), false, String(w));
});

Deno.test("parseInboundOptOuts reads text and button replies", () => {
  const payload = { entry: [{ changes: [{ value: { messages: [
    { from: "22674750815", type: "text", text: { body: "STOP" }, timestamp: "1797400000" },
    { from: "22670000000", type: "text", text: { body: "Bonjour" } },
    { from: "22671111111", type: "button", button: { text: "Arrêt" } },
  ] } }] }] };
  assertEquals(parseInboundOptOuts(payload, "2026-12-16T00:00:00.000Z"), [
    { phone: "+22674750815", at: new Date(1797400000 * 1000).toISOString() },
    { phone: "+22671111111", at: "2026-12-16T00:00:00.000Z" },
  ]);
  assertEquals(parseInboundOptOuts({}), []);
});

Deno.test("status updates carry the Meta error code (131050 = marketing stopped)", () => {
  const u = parseStatusUpdates({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.1", status: "failed", timestamp: "1797400000", errors: [{ code: 131050, title: "stopped" }] }] } }] }] });
  assertEquals(u[0].errorCode, 131050);
});
