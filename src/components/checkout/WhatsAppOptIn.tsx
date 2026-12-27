import { WhatsappLogo } from '@phosphor-icons/react';
import { useTx } from '../../context/TranslationContext';

interface WhatsAppOptInProps {
  /** Where the number comes from, shown in the helper line. */
  helper?: string;
}

/**
 * Shown when this checkout will deliver the tickets on WhatsApp (no real e-mail).
 * A buyer with a real inbox does not see it: they get the tickets by e-mail only.
 */
export default function WhatsAppOptIn({
  helper = 'Un seul message avec le lien de vos billets, sur ce numéro. Pas de publicité.',
}: WhatsAppOptInProps) {
  const tx = useTx();
  return (
    <div
      className="flex items-start gap-3 rounded-xl border border-line bg-paper p-3"
      data-testid="whatsapp-optin"
    >
      <WhatsappLogo size={18} weight="fill" className="mt-px shrink-0 text-[#25D366]" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold leading-snug text-ink">
          {tx("Vos billets seront envoyés sur WhatsApp")}
        </span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-mute/85">{tx(helper)}</span>
      </span>
    </div>
  );
}
