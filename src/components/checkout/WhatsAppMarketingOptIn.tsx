import { Megaphone } from '@phosphor-icons/react';
import { useTx } from '../../context/TranslationContext';

interface WhatsAppMarketingOptInProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * Marketing consent, separate from the ticket message. Checked by default; the buyer can untick it.
 * Stored in whatsapp_marketing_contacts (set_whatsapp_marketing_opt_in). « STOP » unsubscribes.
 */
export default function WhatsAppMarketingOptIn({ checked, onChange }: WhatsAppMarketingOptInProps) {
  const tx = useTx();
  return (
    <label
      htmlFor="checkout-whatsapp-marketing-optin"
      className="mt-2 flex items-start gap-3 rounded-xl border border-line bg-paper p-3 cursor-pointer select-none"
      data-testid="whatsapp-marketing-optin"
    >
      <input
        id="checkout-whatsapp-marketing-optin"
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 rounded border-line accent-brand"
      />
      <span className="min-w-0">
        <span className="flex items-start gap-1.5 text-[13px] font-semibold leading-snug text-ink">
          <Megaphone size={18} weight="fill" className="mt-px shrink-0 text-brand" aria-hidden="true" />
          <span>{tx("Recevoir les nouveaux événements Temba sur WhatsApp")}</span>
        </span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-mute/85">
          {tx("Facultatif. Quelques messages sur les événements à venir. Répondez STOP pour vous désabonner.")}
        </span>
      </span>
    </label>
  );
}
