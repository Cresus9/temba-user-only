import { WhatsappLogo } from '@phosphor-icons/react';

interface WhatsAppOptInProps {
  /** Where the number comes from, shown in the helper line. */
  helper?: string;
}

/**
 * Ticket delivery on WhatsApp is automatic once a phone number is known.
 * This is a notice, not a choice: marketing messages stay on their own checkbox.
 */
export default function WhatsAppOptIn({
  helper = 'Un seul message avec le lien de vos billets, sur ce numéro. Pas de publicité.',
}: WhatsAppOptInProps) {
  return (
    <div
      className="flex items-start gap-3 rounded-xl border border-line bg-paper p-3"
      data-testid="whatsapp-optin"
    >
      <WhatsappLogo size={18} weight="fill" className="mt-px shrink-0 text-[#25D366]" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold leading-snug text-ink">
          Vos billets seront aussi envoyés sur WhatsApp
        </span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-mute/85">{helper}</span>
      </span>
    </div>
  );
}
