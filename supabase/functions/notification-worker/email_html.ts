// Notification e-mail HTML (Temba layout). Kept out of index.ts so it can be tested and previewed.
import { ctaButton, escapeHtml, TICKET_EMAIL_LOGO, tembaEmailLayout } from "../_shared/email.ts";
import { emailFooter, emailImageUrl } from "./email_parts.ts";
import { absUrl } from "./push.ts";

export type EmailRow = {
  user_id?: string | null;
  title: string | null;
  message: string | null;
  action_url: string | null;
  metadata: Record<string, unknown>;
};

export function emailHtml(row: EmailRow): string {
  const title = escapeHtml(row.title ?? "Temba");
  const message = escapeHtml(row.message ?? "");
  const cta = (row.metadata?.cta_label as string) || "Voir mes billets";
  const image = emailImageUrl(row.metadata);
  const imageHtml = image
    ? `<img src="${escapeHtml(image)}" width="100%" alt="" style="display:block;width:100%;max-width:520px;height:auto;margin:20px 0 0;border:0;border-radius:14px;">`
    : "";
  return tembaEmailLayout({
    preheader: row.message ?? undefined,
    bodyHtml: `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="background:#3D3FE2;border-radius:14px;padding:18px 20px;text-align:left;">
          <img src="${TICKET_EMAIL_LOGO}" height="26" alt="Temba" style="display:block;height:26px;width:auto;border:0;">
        </td></tr></table>
      ${imageHtml}
      <h1 style="margin:24px 0 10px;font-family:Inter,Helvetica,Arial,sans-serif;font-size:24px;line-height:1.25;letter-spacing:-0.02em;font-weight:700;color:#14172A;">${title}</h1>
      <p style="margin:0 0 24px;font-family:Inter,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#4A4F63;">${message}</p>
      ${ctaButton(absUrl(row.action_url), cta)}
      <p style="margin:20px 0 0;font-family:Inter,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.55;color:#6B7288;">
        ${escapeHtml(emailFooter(row))}
      </p>`,
  });
}
