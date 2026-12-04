import { useEffect, useState } from 'react';
import { BellRinging, CalendarCheck, Megaphone, PaperPlaneTilt, Ticket, X, CheckCircle } from '@phosphor-icons/react';
import { notificationService } from '../../services/notificationService';
import {
  PUSH_PROMPT_DISMISSED_KEY,
  browserPushSupported,
  shouldOfferPushPrompt,
} from '../../utils/pushPrompt';

type Phase = 'hidden' | 'offer' | 'asking' | 'enabled' | 'blocked';

type Props = {
  signedIn: boolean;
  /** Delay before the card slides in, so the tickets render first. */
  delayMs?: number;
  /** Test/preview hook: force a phase without touching browser permission. */
  forcePhase?: Phase;
  onTrack?: (event: 'push_prompt_shown' | 'push_prompt_accepted' | 'push_prompt_dismissed' | 'push_prompt_blocked') => void;
};

const BENEFITS = [
  { Icon: Ticket, text: 'La confirmation de vos prochaines commandes' },
  { Icon: CalendarCheck, text: 'Le rappel la veille et le jour J' },
  { Icon: PaperPlaneTilt, text: 'Un billet qu’on vous transfère' },
  { Icon: Megaphone, text: 'Les actualités d’événements, que vous pouvez désactiver dans vos préférences' },
];

/**
 * Post-purchase web push opt-in (shown on the booking confirmation page).
 * Signed-in buyers only; never shown again once the browser has decided, and snoozed 30 days after « Plus tard ».
 * The real browser prompt is OneSignal's (so the subscription is linked to the Temba user id).
 */
export default function PushOptInPrompt({ signedIn, delayMs = 1500, forcePhase, onTrack }: Props) {
  const [phase, setPhase] = useState<Phase>(forcePhase ?? 'hidden');

  useEffect(() => {
    if (forcePhase) return;
    let dismissedAt: string | null = null;
    try {
      dismissedAt = localStorage.getItem(PUSH_PROMPT_DISMISSED_KEY);
    } catch {
      /* private mode */
    }
    const supported = browserPushSupported();
    const ok = shouldOfferPushPrompt({
      signedIn,
      supported,
      permission: supported ? Notification.permission : null,
      dismissedAt,
      now: new Date(),
    });
    if (!ok) return;
    const t = setTimeout(() => {
      setPhase('offer');
      onTrack?.('push_prompt_shown');
    }, delayMs);
    return () => clearTimeout(t);
  }, [signedIn, delayMs, forcePhase, onTrack]);

  useEffect(() => {
    if (phase !== 'enabled') return;
    const t = setTimeout(() => setPhase('hidden'), 4000);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === 'hidden') return null;

  const dismiss = () => {
    try {
      localStorage.setItem(PUSH_PROMPT_DISMISSED_KEY, new Date().toISOString());
    } catch {
      /* ignore */
    }
    onTrack?.('push_prompt_dismissed');
    setPhase('hidden');
  };

  const enable = async () => {
    setPhase('asking');
    let granted = false;
    try {
      granted = await notificationService.requestPushPermission();
    } catch {
      granted = false;
    }
    if (granted) {
      onTrack?.('push_prompt_accepted');
      setPhase('enabled');
    } else {
      onTrack?.('push_prompt_blocked');
      setPhase(typeof Notification !== 'undefined' && Notification.permission === 'denied' ? 'blocked' : 'hidden');
    }
  };

  return (
    <div
      role="dialog"
      aria-labelledby="push-optin-title"
      className="fixed inset-x-3 bottom-3 z-40 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[380px]"
    >
      <div className="relative overflow-hidden rounded-2xl border border-line bg-paper shadow-pop">
        {phase !== 'enabled' && phase !== 'blocked' && (
          <button
            type="button"
            onClick={dismiss}
            aria-label="Fermer"
            className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full text-ink-3 hover:bg-line-soft"
          >
            <X size={16} weight="bold" />
          </button>
        )}

        {phase === 'enabled' ? (
          <div className="flex items-center gap-3 p-5">
            <CheckCircle size={28} weight="fill" className="shrink-0 text-ok" />
            <p className="text-[14px] leading-snug text-ink">
              <span className="font-bold">C’est activé.</span> Vous recevrez le rappel de votre événement.
            </p>
          </div>
        ) : phase === 'blocked' ? (
          <div className="p-5">
            <p className="text-[14px] font-bold text-ink">Notifications bloquées</p>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-3">
              Votre navigateur bloque les notifications de tembas.com. Vous pouvez les autoriser dans ses réglages.
            </p>
            <button
              type="button"
              onClick={() => setPhase('hidden')}
              className="mt-4 h-10 w-full rounded-lg border border-line text-[14px] font-medium text-ink hover:border-brand/40"
            >
              Compris
            </button>
          </div>
        ) : (
          <div className="p-5">
            <div className="flex items-start gap-3 pr-8">
              <span className="relative grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand">
                <BellRinging size={24} weight="fill" />
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-brand-50" />
              </span>
              <div>
                <p id="push-optin-title" className="font-display text-[17px] font-bold leading-tight text-ink">
                  Ne manquez rien de votre événement
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-3">
                  Activez les notifications sur ce navigateur pour être prévenu :
                </p>
              </div>
            </div>
            <ul className="mt-4 space-y-2">
              {BENEFITS.map(({ Icon, text }) => (
                <li key={text} className="flex items-center gap-2.5 text-[13px] text-ink-2">
                  <Icon size={18} weight="regular" className="shrink-0 text-brand" />
                  {text}
                </li>
              ))}
            </ul>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={dismiss}
                className="h-11 flex-1 rounded-lg border border-line text-[14px] font-medium text-ink-2 hover:border-brand/40 hover:text-brand"
              >
                Plus tard
              </button>
              <button
                type="button"
                onClick={enable}
                disabled={phase === 'asking'}
                className="h-11 flex-[1.6] rounded-lg bg-brand text-[14px] font-bold text-paper hover:bg-brand-700 disabled:opacity-60"
              >
                {phase === 'asking' ? 'Un instant…' : 'Activer les notifications'}
              </button>
            </div>
            <p className="mt-3 text-[11px] leading-snug text-ink-4">
              Vous pouvez désactiver les actualités d’événements à tout moment depuis Profil › Notifications.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
