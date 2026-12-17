/**
 * One ticket channel per paid order. A real inbox gets e-mail only.
 * A phone-only account or a guest with no real e-mail gets WhatsApp only.
 * `@temba.temp` is the synthetic login for phone accounts, not an inbox.
 */
import { realEmail } from "./email.ts";
import {
  normalizeE164,
  phoneFromTembaTempEmail,
  type BuyerPhoneSource,
} from "./whatsappPhone.ts";

export type PaidTicketChannel = "email" | "whatsapp";

/** One decision for a delivery. Senders reuse it and do not read auth again. */
export type PaidChannelDecision = {
  channel: PaidTicketChannel;
  authEmail: string | null;
};

export type PaidChannelInput = {
  /** True when orders.user_id is set. */
  hasAccount: boolean;
  /** profiles.email and the auth login email. */
  accountEmails?: Array<string | null | undefined>;
  /** guest_orders.email and orders.guest_email. */
  guestEmails?: Array<string | null | undefined>;
};

function firstRealEmail(values: Array<string | null | undefined> | undefined): string | undefined {
  for (const value of values ?? []) {
    const email = realEmail(value);
    if (email) return email;
  }
  return undefined;
}

export function choosePaidTicketChannel(input: PaidChannelInput): PaidTicketChannel {
  const emails = input.hasAccount ? input.accountEmails : input.guestEmails;
  return firstRealEmail(emails) ? "email" : "whatsapp";
}

export type PaidWhatsAppPhoneInput = {
  hasAccount: boolean;
  whatsappPhone?: unknown;
  paymentPhone?: unknown;
  profilePhone?: unknown;
  guestPhone?: unknown;
  /** Profile and auth emails. Digits are read only from `<digits>@temba.temp`. */
  accountEmails?: unknown[];
};

/**
 * Phone used only after the channel is WhatsApp.
 * Account: whatsapp_phone, payment, profile, then `<digits>@temba.temp`.
 * Guest: payment phone, then whatsapp_phone, then guest_orders.phone.
 */
export function phoneForPaidWhatsApp(
  input: PaidWhatsAppPhoneInput,
): { phone: string; source: BuyerPhoneSource } | null {
  const take = (raw: unknown, source: BuyerPhoneSource) => {
    const phone = normalizeE164(raw);
    return phone ? { phone, source } : null;
  };
  if (input.hasAccount) {
    return (
      take(input.whatsappPhone, "order") ||
      take(input.paymentPhone, "payment") ||
      take(input.profilePhone, "profile") ||
      firstTembaTemp(input.accountEmails) ||
      null
    );
  }
  return (
    take(input.paymentPhone, "payment") ||
    take(input.whatsappPhone, "order") ||
    take(input.guestPhone, "guest") ||
    null
  );
}

function firstTembaTemp(emails: unknown[] | undefined): { phone: string; source: BuyerPhoneSource } | null {
  for (const email of emails ?? []) {
    const phone = phoneFromTembaTempEmail(email);
    if (phone) return { phone, source: "account_email" };
  }
  return null;
}

/** A WhatsApp row in one of these states already owns the order. `failed` does not. */
export const WHATSAPP_CHANNEL_HELD = new Set(["queued", "accepted", "sent", "delivered", "read"]);

export function whatsAppHoldsChannel(status: unknown): boolean {
  return WHATSAPP_CHANNEL_HELD.has(String(status ?? ""));
}

type AuthLookup = {
  auth?: {
    admin?: {
      getUserById?: (userId: string) => Promise<{ data?: { user?: { email?: unknown } }; error?: unknown }>;
    };
  };
};

export async function readAuthEmail(supabase: AuthLookup, userId: string): Promise<string | null> {
  try {
    const getUser = supabase?.auth?.admin?.getUserById;
    if (typeof getUser !== "function") return null;
    const { data, error } = await getUser.call(supabase.auth!.admin, userId);
    if (error) return null;
    const email = data?.user?.email;
    return typeof email === "string" ? email : null;
  } catch {
    return null;
  }
}
