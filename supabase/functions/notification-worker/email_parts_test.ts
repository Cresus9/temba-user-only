import { assertEquals } from "jsr:@std/assert@1";
import { capKey, emailFooter, emailImageUrl, GUEST_FOOTER, isGuestRow, MEMBER_FOOTER } from "./email_parts.ts";

Deno.test("image: only https, no quotes or spaces", () => {
  assertEquals(emailImageUrl({ image_url: "https://cdn.tembas.com/a.jpg" }), "https://cdn.tembas.com/a.jpg");
  assertEquals(emailImageUrl({ image_url: "http://x/a.jpg" }), undefined);
  assertEquals(emailImageUrl({ image_url: 'https://x/a.jpg" onerror="x' }), undefined);
  assertEquals(emailImageUrl({}), undefined);
  assertEquals(emailImageUrl(null), undefined);
});

Deno.test("guest rows get the purchase footer", () => {
  assertEquals(isGuestRow({ user_id: null, metadata: { guest: true } }), true);
  assertEquals(emailFooter({ user_id: null, metadata: { guest: true } }), GUEST_FOOTER);
  assertEquals(emailFooter({ user_id: "u1", metadata: { guest: true } }), MEMBER_FOOTER);
  assertEquals(emailFooter({ user_id: "u1", metadata: {} }), MEMBER_FOOTER);
});

Deno.test("cap key: user id, else guest address", () => {
  assertEquals(capKey({ user_id: "u1", email: "a@b.c", delivery_method: "email" }), "u1:email");
  assertEquals(capKey({ user_id: null, email: " A@B.c ", delivery_method: "email" }), "guest:a@b.c:email");
});

import { emailHtml } from "./email_html.ts";
Deno.test("guest reminder e-mail: image, guest footer, find-tickets link, escaped text", () => {
  const html = emailHtml({
    user_id: null, title: "C'est demain : <Test>", message: "Rendez-vous demain à 20h.", action_url: "/find-tickets",
    metadata: { guest: true, image_url: "https://cdn.example.com/e.jpg", cta_label: "Retrouver mes billets" },
  });
  if (!html.includes('src="https://cdn.example.com/e.jpg"')) throw new Error("image missing");
  if (!html.includes("https://tembas.com/find-tickets")) throw new Error("link missing");
  if (!html.includes("avez acheté un billet sur Temba")) throw new Error("guest footer missing");
  if (html.includes("<Test>")) throw new Error("title not escaped");
  const member = emailHtml({ user_id: "u1", title: "T", message: "M", action_url: "/profile/my-tickets", metadata: {} });
  if (!member.includes("profil Temba") || member.includes("<img src=\"https://cdn")) throw new Error("member e-mail wrong");
});
