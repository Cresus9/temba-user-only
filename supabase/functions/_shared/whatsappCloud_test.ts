// deno test supabase/functions/_shared/whatsappCloud_test.ts
import { assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import {
  buildTicketTemplateBody,
  cleanParam,
  describeGraphError,
  nextStatus,
  readWhatsAppConfig,
  sendTicketTemplate,
  uploadPdfMedia,
} from "./whatsappCloud.ts";

const env = (vars: Record<string, string>) => (name: string) => vars[name];
const config = { token: "SECRET-TOKEN", phoneNumberId: "123", templateName: "temba_billets_v1", templateLang: "fr", apiVersion: "v23.0" };
const input = {
  to: "22670123456", mediaId: "m1", filename: "Temba-billets-AB12CD34.pdf", buyerName: "Awa",
  eventTitle: "Festival de la Zone 1", dateText: "samedi 19 décembre 2026", orderRef: "AB12CD34", ticketsPath: "find-tickets",
};

Deno.test("config is null (feature off) unless token, phone number id and template are all set", () => {
  assertEquals(readWhatsAppConfig(env({})), null);
  assertEquals(readWhatsAppConfig(env({ WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1" })), null);
  assertEquals(readWhatsAppConfig(env({ WHATSAPP_TOKEN: "t", WHATSAPP_TEMPLATE_NAME: "x" })), null);
  assertEquals(readWhatsAppConfig(env({ WHATSAPP_TOKEN: " ", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_TEMPLATE_NAME: "x" })), null);
  const c = readWhatsAppConfig(env({ WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_TEMPLATE_NAME: "x" }));
  assertEquals(c?.templateLang, "fr");
  assertEquals(c?.apiVersion, "v23.0");
});

Deno.test("cleanParam respects Meta's parameter rules", () => {
  assertEquals(cleanParam("a\nb\t c    d"), "a b c d");
  assertEquals(cleanParam("   "), "-");
  assertEquals(cleanParam("", 10, "à vous"), "à vous");
  assertEquals(cleanParam("x".repeat(100), 10).length, 10);
});

Deno.test("template body: PDF header, 4 body params, URL button suffix", () => {
  const body: any = buildTicketTemplateBody(config, input);
  assertEquals(body.to, "22670123456");
  assertEquals(body.template.name, "temba_billets_v1");
  assertEquals(body.template.language.code, "fr");
  const [header, main, button] = body.template.components;
  assertEquals(header.parameters[0].document, { id: "m1", filename: "Temba-billets-AB12CD34.pdf" });
  assertEquals(main.parameters.map((p: any) => p.text), ["Awa", "Festival de la Zone 1", "samedi 19 décembre 2026", "AB12CD34"]);
  assertEquals(button.sub_type, "url");
  assertEquals(button.parameters[0].text, "find-tickets");
});

Deno.test("nameless guest gets a safe fallback in {{1}}", () => {
  const body: any = buildTicketTemplateBody(config, { ...input, buyerName: "" });
  assertEquals(body.template.components[1].parameters[0].text, "à vous");
});

Deno.test("upload then send call the Graph API with the bearer token only in the header", async () => {
  const calls: { url: string; init: any }[] = [];
  const fetchFn = (url: string, init?: any) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(url.endsWith("/media") ? { id: "media-9" } : { messages: [{ id: "wamid.XYZ" }] }), { status: 200 }),
    );
  };
  const mediaId = await uploadPdfMedia(config, new Uint8Array([1, 2, 3]), "t.pdf", fetchFn);
  assertEquals(mediaId, "media-9");
  const wamid = await sendTicketTemplate(config, { ...input, mediaId }, fetchFn);
  assertEquals(wamid, "wamid.XYZ");
  assertEquals(calls[0].url, "https://graph.facebook.com/v23.0/123/media");
  assertEquals(calls[1].url, "https://graph.facebook.com/v23.0/123/messages");
  assertEquals(calls[1].init.headers.Authorization, "Bearer SECRET-TOKEN");
  assertEquals(String(calls[1].init.body).includes("SECRET-TOKEN"), false);
  assertEquals(calls[0].init.body instanceof FormData, true);
});

Deno.test("Graph errors become short messages without the token", async () => {
  const fetchFn = () =>
    Promise.resolve(new Response(JSON.stringify({ error: { message: "Template not approved", code: 132001, error_subcode: 2494073 } }), { status: 400 }));
  const err = await assertRejects(() => sendTicketTemplate(config, input, fetchFn));
  assertStringIncludes((err as Error).message, "code 132001");
  assertEquals((err as Error).message.includes("SECRET-TOKEN"), false);
  assertEquals(describeGraphError(500, null), "HTTP 500");
});

Deno.test("status never moves backwards", () => {
  assertEquals(nextStatus("accepted", "sent"), "sent");
  assertEquals(nextStatus("sent", "delivered"), "delivered");
  assertEquals(nextStatus("delivered", "sent"), null);
  assertEquals(nextStatus("read", "delivered"), null);
  assertEquals(nextStatus("read", "failed"), null);
  assertEquals(nextStatus("accepted", "failed"), "failed");
  assertEquals(nextStatus("failed", "delivered"), "delivered");
  assertEquals(nextStatus("accepted", "deleted"), null);
});
