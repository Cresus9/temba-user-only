/**
 * Twilio SMS for Temba OTP codes. Shared by send-otp and the WhatsApp webhook fallback
 * so the message text stays the one the hourly cap counts (body starts with SMS_PREFIX).
 * Secrets are only read from env and never logged. The SMS body contains the code and
 * must not be written to logs.
 */

export const SMS_PREFIX = "Votre code de vérification Temba est";

export function otpSmsBody(code: string): string {
  return `${SMS_PREFIX}: ${code}. Valide 10 minutes.`;
}

export type TwilioConfig = {
  accountSid: string;
  authToken: string;
  fromNumber: string;
};

export type EnvReader = (name: string) => string | undefined;

const denoEnv: EnvReader = (name) => {
  try {
    return (globalThis as { Deno?: { env?: { get: (n: string) => string | undefined } } }).Deno?.env?.get(name);
  } catch {
    return undefined;
  }
};

export function readTwilioConfig(env: EnvReader = denoEnv): TwilioConfig | null {
  const accountSid = (env("TWILIO_ACCOUNT_SID") || "").trim();
  const authToken = (env("TWILIO_AUTH_TOKEN") || "").trim();
  const fromNumber = (env("TWILIO_PHONE_NUMBER") || "").trim();
  if (!accountSid || !authToken || !fromNumber) return null;
  return { accountSid, authToken, fromNumber };
}

const MSG_FAILED = "Échec de l'envoi du SMS. Veuillez réessayer dans un instant.";

interface TwilioErrorBody {
  code?: number;
  message?: string;
  more_info?: string;
  status?: number;
}

export function mapTwilioError(err: TwilioErrorBody | null, fallback = MSG_FAILED): string {
  if (!err) return fallback;
  switch (err.code) {
    case 21211:
      return "Numéro de téléphone invalide. Vérifiez et réessayez.";
    case 21408:
      return "Permission refusée : SMS international désactivé pour ce pays.";
    case 21608:
    case 21614:
      return "Service SMS indisponible pour ce numéro.";
    case 30003:
    case 30005:
      return "Le téléphone est éteint ou injoignable.";
    case 30006:
      return "Le numéro ne peut pas recevoir de SMS.";
    default:
      return fallback;
  }
}

export type SmsSendResult =
  | { ok: true; sid: string }
  | { ok: false; status: number; error: string; raw: string };

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export async function sendTwilioSMS(
  opts: TwilioConfig & { toNumber: string; body: string },
  fetchFn: FetchLike = fetch,
): Promise<SmsSendResult> {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${opts.accountSid}/Messages.json`;
  const form = new URLSearchParams();
  form.append("To", opts.toNumber);
  form.append("From", opts.fromNumber);
  form.append("Body", opts.body);

  const res = await fetchFn(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${opts.accountSid}:${opts.authToken}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "temba-otp/1.0 (Supabase Edge)",
      Accept: "application/json",
    },
    body: form.toString(),
  });

  const raw = await res.text();

  if (!res.ok) {
    let parsed: TwilioErrorBody | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    return { ok: false, status: res.status, error: mapTwilioError(parsed), raw };
  }

  try {
    const data = JSON.parse(raw);
    return { ok: true, sid: data.sid };
  } catch {
    return { ok: true, sid: "unknown" };
  }
}

/**
 * Number of Temba OTP SMS sent to `toNumber` in the last hour, read from Twilio's message log.
 * Returns null when the count is unavailable (callers then fail open and rely on the 60 s cooldown).
 */
export async function countRecentOtpSms(
  opts: Pick<TwilioConfig, "accountSid" | "authToken"> & { toNumber: string },
  fetchFn: FetchLike = fetch,
): Promise<number | null> {
  const since = Date.now() - 60 * 60 * 1000;
  const sinceDay = new Date(since).toISOString().slice(0, 10); // Twilio filters by UTC day only
  const params = new URLSearchParams({ To: opts.toNumber, "DateSent>": sinceDay, PageSize: "50" });
  const url = `https://api.twilio.com/2010-04-01/Accounts/${opts.accountSid}/Messages.json?${params}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetchFn(url, {
      headers: {
        Authorization: `Basic ${btoa(`${opts.accountSid}:${opts.authToken}`)}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn("Twilio message count unavailable", { status: res.status });
      return null;
    }
    const data = await res.json() as {
      messages?: Array<{ body?: string; date_created?: string; direction?: string }>;
    };
    return (data.messages ?? []).filter((m) => {
      if (!m.body?.startsWith(SMS_PREFIX)) return false;
      if (m.direction && !m.direction.startsWith("outbound")) return false;
      const created = m.date_created ? Date.parse(m.date_created) : NaN;
      return Number.isFinite(created) && created >= since;
    }).length;
  } catch (e) {
    console.warn("Twilio message count failed", e instanceof Error ? e.name : "error");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
