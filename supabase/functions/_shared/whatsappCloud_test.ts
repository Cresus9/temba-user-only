// deno test supabase/functions/_shared/whatsappCloud_test.ts
import { assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import {
  buildOtpAuthenticationTemplateBody,
  buildTicketTemplateBody,
  cleanParam,
  DEFAULT_OTP_TEMPLATE_LANG,
  DEFAULT_OTP_TEMPLATE_NAME,
  describeGraphError,
  nextStatus,
  readOtpWhatsAppConfig,
  readWhatsAppConfig,
  gateAllows,
  readSendGate,
  sendOtpTemplate,
  sendTicketTemplate,
} from "./whatsappCloud.ts";
import { normalizeE164 } from "./whatsappPhone.ts";

const env = (vars: Record<string, string>) => (name: string) => vars[name];
const config = { token: "SECRET-TOKEN", phoneNumberId: "123", templateName: "temba_billets_v1", templateLang: "fr", apiVersion: "v23.0" };
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const input = {
  to: "22670123456", buyerName: "Awa",
  eventTitle: "Festival de la Zone 1", dateText: "samedi 19 décembre 2026", ticketsPath: "t/" + TOKEN,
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

Deno.test("template body matches the approved temba_billets_v1: text header (no component), 3 body params, URL button", () => {
  const body: any = buildTicketTemplateBody(config, input);
  assertEquals(body.to, "22670123456");
  assertEquals(body.template.name, "temba_billets_v1");
  assertEquals(body.template.language.code, "fr");
  assertEquals(body.template.components.length, 2);
  const [main, button] = body.template.components;
  assertEquals(main.type, "body");
  assertEquals(main.parameters.map((p: any) => p.text), ["Awa", "Festival de la Zone 1", "samedi 19 décembre 2026"]);
  assertEquals(button.type, "button");
  assertEquals(button.sub_type, "url");
  assertEquals(button.index, "0");
  assertEquals(button.parameters[0].text, "t/" + TOKEN);
  assertEquals(body.template.components.some((c: any) => c.type === "header"), false);
});

Deno.test("nameless guest gets a safe fallback in {{1}}", () => {
  const body: any = buildTicketTemplateBody(config, { ...input, buyerName: "" });
  assertEquals(body.template.components[0].parameters[0].text, "à vous");
});

Deno.test("send calls the Graph API with the bearer token only in the header", async () => {
  const calls: { url: string; init: any }[] = [];
  const fetchFn = (url: string, init?: any) => {
    calls.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify({ messages: [{ id: "wamid.XYZ" }] }), { status: 200 }));
  };
  const wamid = await sendTicketTemplate(config, input, fetchFn);
  assertEquals(wamid, "wamid.XYZ");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, "https://graph.facebook.com/v23.0/123/messages");
  assertEquals(calls[0].init.headers.Authorization, "Bearer SECRET-TOKEN");
  assertEquals(String(calls[0].init.body).includes("SECRET-TOKEN"), false);
});

Deno.test("kill switch: off by default, allowlist only, or fully enabled", () => {
  const norm = (r: string) => normalizeE164(r);
  const off = readSendGate(env({}), norm);
  assertEquals(off, { enabled: false, allowlist: [] });
  assertEquals(gateAllows(off, "+22670123456"), false);
  const test = readSendGate(env({ WHATSAPP_TEST_ALLOWLIST: "70 12 34 56, +22671000000;0022672000000" }), norm);
  assertEquals(test.enabled, false);
  assertEquals(test.allowlist, ["+22670123456", "+22671000000", "+22672000000"]);
  assertEquals(gateAllows(test, "+22670123456"), true);
  assertEquals(gateAllows(test, "+22679999999"), false);
  assertEquals(readSendGate(env({ WHATSAPP_SEND_ENABLED: "yes" }), norm).enabled, false);
  const on = readSendGate(env({ WHATSAPP_SEND_ENABLED: "TRUE" }), norm);
  assertEquals(gateAllows(on, "+22679999999"), true);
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
  assertEquals(nextStatus("delivered", "failed"), null);
  assertEquals(nextStatus("accepted", "failed"), "failed");
  assertEquals(nextStatus("failed", "failed"), "failed");
  assertEquals(nextStatus("failed", "delivered"), "delivered");
  assertEquals(nextStatus("accepted", "deleted"), null);
});

Deno.test("OTP config defaults to the approved temba_code_v1 template in French", () => {
  assertEquals(DEFAULT_OTP_TEMPLATE_NAME, "temba_code_v1");
  assertEquals(DEFAULT_OTP_TEMPLATE_LANG, "fr");
  assertEquals(readOtpWhatsAppConfig(env({})), null);
  assertEquals(readOtpWhatsAppConfig(env({ WHATSAPP_TOKEN: "t" })), null);
  const c = readOtpWhatsAppConfig(env({ WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1510996955431388" }));
  assertEquals(c?.templateName, "temba_code_v1");
  assertEquals(c?.templateLang, "fr");
  assertEquals(c?.apiVersion, "v23.0");
  const named = readOtpWhatsAppConfig(env({
    WHATSAPP_TOKEN: "t",
    WHATSAPP_PHONE_NUMBER_ID: "1",
    WHATSAPP_OTP_TEMPLATE_NAME: "custom_otp_template",
    WHATSAPP_OTP_TEMPLATE_LANG: "en",
  }));
  assertEquals(named?.templateName, "custom_otp_template");
  assertEquals(named?.templateLang, "en");
});

Deno.test("OTP template payload matches temba_code_v1: body {{1}} and copy-code URL button {{1}}", () => {
  const body: any = buildOtpAuthenticationTemplateBody(
    { templateName: "temba_code_v1", templateLang: "fr" },
    { to: "22670123456", code: "482913" },
  );
  assertEquals(body.messaging_product, "whatsapp");
  assertEquals(body.to, "22670123456");
  assertEquals(body.type, "template");
  assertEquals(body.template.name, "temba_code_v1");
  assertEquals(body.template.language.code, "fr");
  assertEquals(body.template.components.length, 2);
  const [main, button] = body.template.components;
  assertEquals(main, { type: "body", parameters: [{ type: "text", text: "482913" }] });
  assertEquals(button, {
    type: "button",
    sub_type: "url",
    index: "0",
    parameters: [{ type: "text", text: "482913" }],
  });
  assertEquals(body.template.components.some((c: any) => c.type === "footer" || c.type === "header"), false);
});

Deno.test("sendOtpTemplate posts temba_code_v1 with the bearer token only in the header", async () => {
  const calls: { url: string; init: any }[] = [];
  const fetchFn = (url: string, init?: any) => {
    calls.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify({ messages: [{ id: "wamid.OTP" }] }), { status: 200 }));
  };
  const otpConfig = {
    token: "SECRET-TOKEN",
    phoneNumberId: "1510996955431388",
    templateName: DEFAULT_OTP_TEMPLATE_NAME,
    templateLang: "fr",
    apiVersion: "v23.0",
  };
  const wamid = await sendOtpTemplate(otpConfig, { to: "22670123456", code: "482913" }, fetchFn);
  assertEquals(wamid, "wamid.OTP");
  assertEquals(calls[0].url, "https://graph.facebook.com/v23.0/1510996955431388/messages");
  assertEquals(calls[0].init.headers.Authorization, "Bearer SECRET-TOKEN");
  const sent = JSON.parse(calls[0].init.body);
  assertEquals(sent.template.name, "temba_code_v1");
  assertEquals(String(calls[0].init.body).includes("SECRET-TOKEN"), false);
});
