import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildPushPayload } from "./push.ts";

const row = {
  queue_id: "q1", notification_id: "n1", user_id: "u1", title: "Commande confirmée", message: "Vos billets sont prêts.",
  action_url: "/profile/my-tickets",
  metadata: { kind: "order_confirmed", event_id: "e1", order_id: "o1", image_url: "https://cdn.example.com/a.jpg" },
};

Deno.test("carries the in-app route and ids for the mobile click handler", () => {
  const p = buildPushPayload(row, "app") as any;
  assertEquals(p.data, { notification_id: "n1", kind: "order_confirmed", action_url: "/profile/my-tickets", route: "/profile/my-tickets", event_id: "e1", order_id: "o1" });
  assertEquals(p.include_aliases, { external_id: ["u1"] });
  assertEquals(p.idempotency_key, "q1");
});

Deno.test("uses web_url (web push only), never url", () => {
  const p = buildPushPayload(row, "app") as any;
  assertEquals(p.web_url, "https://tembas.com/profile/my-tickets");
  assertEquals("url" in p, false);
});

Deno.test("attaches https images only", () => {
  assertEquals((buildPushPayload(row, "app") as any).big_picture, "https://cdn.example.com/a.jpg");
  const p = buildPushPayload({ ...row, metadata: { kind: "x", image_url: "http://insecure/a.jpg" } }, "app") as any;
  assertEquals(p.big_picture, undefined);
  assertEquals(p.ios_attachments, undefined);
});

Deno.test("no action url → no route, web_url falls back to the site", () => {
  const p = buildPushPayload({ ...row, action_url: null, metadata: {} }, "app") as any;
  assertEquals(p.data, { notification_id: "n1" });
  assertEquals(p.web_url, "https://tembas.com");
});
