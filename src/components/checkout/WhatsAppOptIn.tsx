import { WhatsappLogo } from '@phosphor-icons/react';

interface WhatsAppOptInProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Where the number comes from, shown in the helper line. */
  helper?: string;
}

/**
 * "Recevoir mes billets sur WhatsApp". Pre-checked by the parent when a phone number is entered.
 * One message with the tickets, sent after payment. No promotional messages.
 */
export default function WhatsAppOptIn({ checked, onChange, helper = 'Un seul message avec le lien de vos billets, sur ce numéro. Pas de publicité.' }: WhatsAppOptInProps) {
  return (
    <label
      htmlFor="checkout-whatsapp-optin"
      className="flex items-start gap-3 rounded-xl border border-line bg-paper p-3 cursor-pointer select-none"
      data-testid="whatsapp-optin"
    >
      <input
        id="checkout-whatsapp-optin"
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 rounded border-line accent-brand"
      />
      <span className="min-w-0">
        <span className="flex items-start gap-1.5 text-[13px] font-semibold leading-snug text-ink">
          <WhatsappLogo size={18} weight="fill" className="mt-px shrink-0 text-[#25D366]" aria-hidden="true" />
          <span>Recevoir mes billets sur WhatsApp</span>
        </span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-mute/85">{helper}</span>
      </span>
    </label>
  );
}
