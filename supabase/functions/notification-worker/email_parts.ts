// Pure pieces of the notification e-mail (unit-tested in email_parts_test.ts).
//
// Wave 2:
// - The event image is shown above the title when metadata.image_url is an https URL.
// - Guest buyers (no Temba account) get reminders and event-change e-mails at their checkout address.
//   Their footer explains why they receive it (transactional, linked to a purchase) instead of pointing to
//   profile settings they do not have.

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export function emailImageUrl(meta: Record<string, unknown> | null | undefined): string | undefined {
  const s = str(meta?.image_url);
  return s && /^https:\/\/[^\s"'<>]+$/i.test(s) ? s : undefined;
}

export function isGuestRow(row: { user_id?: string | null; metadata?: Record<string, unknown> | null }): boolean {
  return !row.user_id && row.metadata?.guest === true;
}

export const MEMBER_FOOTER = "Vous pouvez gérer vos notifications depuis votre profil Temba.";
export const GUEST_FOOTER =
  "Vous recevez cet e-mail car vous avez acheté un billet sur Temba avec cette adresse. Il concerne uniquement votre commande.";

export function emailFooter(row: { user_id?: string | null; metadata?: Record<string, unknown> | null }): string {
  return isGuestRow(row) ? GUEST_FOOTER : MEMBER_FOOTER;
}

/** Key used to count sends inside one worker run (guests have no user id: use their address). */
export function capKey(row: { user_id?: string | null; email?: string | null; delivery_method: string }): string {
  const who = row.user_id || `guest:${(row.email || "").trim().toLowerCase()}`;
  return `${who}:${row.delivery_method}`;
}
