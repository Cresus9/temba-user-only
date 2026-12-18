// deno test --node-modules-dir=none supabase/functions/send-otp/handler_test.ts
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  handleSendOtp,
  otpSendsInLastHour,
  summarizeOtpHour,
  type OtpExisting,
  type OtpHourCounts,
  type SendOtpDb,
  type SendOtpDeps,
} from "./handler.ts";
import { DEFAULT_OTP_TEMPLATE_NAME } from "../_shared/whatsappCloud.ts";

const PHONE = "+22670123456";
const CODE = "482913";
const NOW = new Date("2026-12-18T09:00:00.000Z");

const waConfig = {
  token: "SECRET-TOKEN",
  phoneNumberId: "1510996955431388",
  templateName: DEFAULT_OTP_TEMPLATE_NAME,
  templateLang: "fr",
  apiVersion: "v23.0",
};
const twilio = { accountSid: "AC123", authToken: "twilio-secret", fromNumber: "+15550001111" };

type Call = { url: string; method: string; body: string; auth: string };

function http(opts: {
  waStatus?: number;
  waBody?: unknown;
  waThrow?: boolean;
  smsStatus?: number;
  smsBody?: unknown;
  listMessages?: unknown[];
}) {
  const calls: Call[] = [];
  const fetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const method = init?.method || "GET";
    calls.push({ url, method, body: String(init?.body ?? ""), auth: init?.headers?.Authorization || "" });
    if (url.includes("graph.facebook.com")) {
      if (opts.waThrow) return Promise.reject(new Error("network down"));
      return Promise.resolve(new Response(JSON.stringify(opts.waBody ?? { messages: [{ id: "wamid.OTP1" }] }), {
        status: opts.waStatus ?? 200,
      }));
    }
    if (url.includes("Messages.json") && method === "POST") {
      return Promise.resolve(new Response(JSON.stringify(opts.smsBody ?? { sid: "SM123" }), {
        status: opts.smsStatus ?? 201,
      }));
    }
    if (url.includes("Messages.json")) {
      return Promise.resolve(new Response(JSON.stringify({ messages: opts.listMessages ?? [] }), { status: 200 }));
    }
    return Promise.resolve(new Response("no", { status: 404 }));
  };
  return { calls, fetchFn: fetchFn as typeof fetch };
}

function memory(initial?: OtpExisting | null, hour?: OtpHourCounts | null, logOk = true) {
  let row: OtpExisting | null = initial ?? null;
  const logs: Record<string, unknown>[] = [];
  const rewinds: string[] = [];
  let seq = 0;
  const db: SendOtpDb = {
    readOtp: () => Promise.resolve({ data: row ? { ...row } : null, error: null }),
    saveOtp: (next) => {
      row = {
        created_at: next.created_at,
        expires_at: next.expires_at,
        verified: next.verified,
        attempts: next.attempts,
        max_attempts: row?.max_attempts ?? 5,
      };
      return Promise.resolve({ error: null });
    },
    rewindCooldown: (_phone, createdAt) => {
      rewinds.push(createdAt);
      if (row) row = { ...row, created_at: createdAt };
      return Promise.resolve();
    },
    countRecentWhatsAppOtp: () => Promise.resolve(hour === undefined ? { sends: 0, smsFallbacks: 0 } : hour),
    logWhatsApp: (entry) => {
      if (!logOk) return Promise.resolve({ ok: false });
      const id = `log-${++seq}`;
      logs.push({ ...entry, id });
      return Promise.resolve({ ok: true, id });
    },
    updateWhatsApp: (id, patch) => {
      const found = logs.find((entry) => entry.id === id);
      if (found) Object.assign(found, patch);
      return Promise.resolve();
    },
  };
  return { db, logs, rewinds };
}

function deps(over: Partial<SendOtpDeps> & { fetchFn: typeof fetch; db: SendOtpDb }): SendOtpDeps {
  return {
    twilio,
    whatsapp: waConfig,
    gate: { enabled: true, allowlist: [] },
    now: () => NOW,
    generateCode: () => CODE,
    ...over,
  };
}

const graphPosts = (calls: Call[]) => calls.filter((c) => c.url.includes("graph.facebook.com"));
const smsPosts = (calls: Call[]) => calls.filter((c) => c.url.includes("Messages.json") && c.method === "POST");

Deno.test("WhatsApp success does not call Twilio and logs temba_code_v1", async () => {
  const net = http({});
  const store = memory();
  const result = await handleSendOtp({ phone: "70 12 34 56" }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 200);
  assertEquals(result.body, {
    success: true,
    message: "Code envoyé sur WhatsApp.",
    phone: PHONE,
    channel: "whatsapp",
  });
  assertEquals(graphPosts(net.calls).length, 1);
  assertEquals(smsPosts(net.calls).length, 0);
  const sent = JSON.parse(graphPosts(net.calls)[0].body);
  assertEquals(sent.to, "22670123456");
  assertEquals(sent.template.name, "temba_code_v1");
  assertEquals(sent.template.language.code, "fr");
  assertEquals(sent.template.components[0].parameters[0].text, CODE);
  assertEquals(sent.template.components[1].sub_type, "url");
  assertEquals(sent.template.components[1].index, "0");
  assertEquals(sent.template.components[1].parameters[0].text, CODE);
  assertEquals(graphPosts(net.calls)[0].auth, "Bearer SECRET-TOKEN");
  assertEquals(graphPosts(net.calls)[0].body.includes("SECRET-TOKEN"), false);
  assertEquals(store.logs[0].kind, "otp");
  assertEquals(store.logs[0].template_name, "temba_code_v1");
  assertEquals(store.logs[0].status, "accepted");
  assertEquals(store.logs[0].wa_message_id, "wamid.OTP1");
  assertEquals(store.logs[0].campaign, "otp:2026-12-18T09:00:00.000Z");
  assertEquals(store.rewinds.length, 0);
});

Deno.test("WhatsApp HTTP failure falls back to Twilio SMS in the same request", async () => {
  const net = http({
    waStatus: 400,
    waBody: { error: { message: "Message undeliverable", code: 131026 } },
  });
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 200);
  assertEquals(result.body.channel, "sms");
  assertEquals(result.body.message, "Code envoyé par SMS.");
  assertEquals(graphPosts(net.calls).length, 1);
  assertEquals(smsPosts(net.calls).length, 1);
  assertStringIncludes(smsPosts(net.calls)[0].body, `Votre+code+de+v%C3%A9rification+Temba+est%3A+${CODE}`);
  assertEquals(store.logs[0].status, "failed");
  assertEquals(store.logs[0].template_name, "temba_code_v1");
  assertEquals(store.rewinds.length, 0);
});

Deno.test("WhatsApp network error falls back to Twilio SMS", async () => {
  const net = http({ waThrow: true });
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE, channel: "auto" }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.body.channel, "sms");
  assertEquals(smsPosts(net.calls).length, 1);
});

Deno.test("WhatsApp disabled falls back to Twilio and does not call Meta", async () => {
  const net = http({});
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE }, deps({
    ...store,
    fetchFn: net.fetchFn,
    gate: { enabled: false, allowlist: [] },
  }));
  assertEquals(result.body.channel, "sms");
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(smsPosts(net.calls).length, 1);
  assertEquals(store.logs[0].error, "whatsapp_disabled");
});

Deno.test("allowlisted number still gets WhatsApp while the kill switch is off", async () => {
  const net = http({});
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE }, deps({
    ...store,
    fetchFn: net.fetchFn,
    gate: { enabled: false, allowlist: [PHONE] },
  }));
  assertEquals(result.body.channel, "whatsapp");
  assertEquals(smsPosts(net.calls).length, 0);
});

Deno.test("missing WhatsApp config falls back to Twilio", async () => {
  const net = http({});
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE }, deps({
    ...store,
    fetchFn: net.fetchFn,
    whatsapp: null,
  }));
  assertEquals(result.body.channel, "sms");
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(store.logs[0].error, "whatsapp_unconfigured");
  assertEquals(store.logs[0].template_name, "temba_code_v1");
});

Deno.test("channel sms sends Twilio directly and does not call WhatsApp", async () => {
  const net = http({});
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE, channel: "sms" }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 200);
  assertEquals(result.body.channel, "sms");
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(smsPosts(net.calls).length, 1);
  assertEquals(store.logs.length, 0);
});

Deno.test("both WhatsApp and Twilio failing returns 502 and lifts the cooldown", async () => {
  const net = http({
    waStatus: 500,
    waBody: { error: { message: "temporarily unavailable", code: 1 } },
    smsStatus: 500,
    smsBody: { code: 30003, message: "unreachable" },
  });
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 502);
  assertEquals(result.body.success, false);
  assertEquals(result.body.providerStatus, 500);
  assertEquals(store.rewinds.length, 1);
  assertEquals(graphPosts(net.calls).length, 1);
  assertEquals(smsPosts(net.calls).length, 1);
});

Deno.test("explicit sms failure returns 502 without calling WhatsApp", async () => {
  const net = http({ smsStatus: 400, smsBody: { code: 21211, message: "invalid" } });
  const store = memory();
  const result = await handleSendOtp({ phone: PHONE, channel: "sms" }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 502);
  assertStringIncludes(String(result.body.error), "invalide");
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(store.rewinds.length, 1);
});

Deno.test("cooldown blocks a resend before any send", async () => {
  const net = http({});
  const store = memory({
    created_at: new Date(NOW.getTime() - 10_000).toISOString(),
    expires_at: new Date(NOW.getTime() + 60_000).toISOString(),
    verified: false,
    attempts: 0,
    max_attempts: 5,
  });
  const result = await handleSendOtp({ phone: PHONE }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 429);
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(smsPosts(net.calls).length, 0);
  assertEquals(store.logs.length, 0);
});

Deno.test("five WhatsApp OTP sends in the last hour block another send", async () => {
  const net = http({});
  const store = memory(null, { sends: 5, smsFallbacks: 0 });
  const result = await handleSendOtp({ phone: PHONE }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.status, 429);
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(smsPosts(net.calls).length, 0);
  assertEquals(store.logs.length, 0);
});

Deno.test("a WhatsApp attempt that also sent SMS counts once toward the cap", () => {
  assertEquals(otpSendsInLastHour({ sends: 3, smsFallbacks: 3 }, 3), 3);
  assertEquals(otpSendsInLastHour({ sends: 5, smsFallbacks: 0 }, 0), 5);
  assertEquals(otpSendsInLastHour({ sends: 0, smsFallbacks: 0 }, 5), 5);
  assertEquals(otpSendsInLastHour(null, null), null);
  const hour = summarizeOtpHour([
    { kind: "otp", template_name: "temba_code_v1", status: "accepted", wa_message_id: "wamid.1" },
    { kind: "otp", template_name: "temba_code_v1", status: "failed", error: "send: HTTP 400", sms_fallback_at: null },
    { kind: "otp", template_name: "temba_code_v1", status: "failed", error: "whatsapp_disabled" },
    { kind: "ticket", template_name: "temba_billets_v1", status: "accepted", wa_message_id: "wamid.t" },
  ]);
  assertEquals(hour, { sends: 2, smsFallbacks: 1 });
});

Deno.test("WhatsApp is not called when the OTP log row cannot be stored", async () => {
  const net = http({});
  const store = memory(null, { sends: 0, smsFallbacks: 0 }, false);
  const result = await handleSendOtp({ phone: PHONE }, deps({ ...store, fetchFn: net.fetchFn }));
  assertEquals(result.body.channel, "sms");
  assertEquals(graphPosts(net.calls).length, 0);
  assertEquals(smsPosts(net.calls).length, 1);
});

Deno.test("{ phone } is accepted and an unknown channel is rejected", async () => {
  const net = http({});
  const ok = await handleSendOtp({ phone: PHONE }, deps({ ...memory(), fetchFn: net.fetchFn }));
  assertEquals(ok.body.channel, "whatsapp");
  const bad = await handleSendOtp({ phone: PHONE, channel: "email" }, deps({ ...memory(), fetchFn: net.fetchFn }));
  assertEquals(bad.status, 400);
});
