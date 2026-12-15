import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle, SpinnerGap, WarningCircle } from '@phosphor-icons/react';
import PageSEO from '../components/SEO/PageSEO';
import { supabase } from '../lib/supabase-client';

type State = 'idle' | 'loading' | 'done' | 'error';

/** One-click opt-out of abandoned-checkout reminders. The link in the e-mail carries a signed address (e) and signature (s). */
export default function ReminderUnsubscribe() {
  const [params] = useSearchParams();
  const e = params.get('e') || '';
  const s = params.get('s') || '';
  const [state, setState] = useState<State>('idle');

  const confirm = async () => {
    setState('loading');
    try {
      const { data } = await supabase.functions.invoke('send-checkout-reminders', { body: { action: 'unsubscribe', e, s } });
      if (data && (data as { status?: string }).status === 'unsubscribed') setState('done');
      else setState('error');
    } catch {
      setState('error');
    }
  };

  const invalid = !e || !s;

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <PageSEO title="Rappels de commande — Temba" description="Ne plus recevoir les rappels de commande Temba." robots="noindex, nofollow" />
      <div className="rounded-xl2 border border-line bg-paper p-6 shadow-card text-center">
        {state === 'done' ? (
          <>
            <CheckCircle size={40} weight="fill" className="mx-auto mb-3 text-brand" />
            <h1 className="text-xl font-bold text-ink">C’est noté</h1>
            <p className="mt-2 text-sm text-ink-mute">Vous ne recevrez plus de rappels de commande par e-mail.</p>
            <Link to="/" className="mt-5 inline-block text-sm font-semibold text-brand">Retour à l’accueil</Link>
          </>
        ) : invalid ? (
          <>
            <WarningCircle size={40} weight="fill" className="mx-auto mb-3 text-ink-mute" />
            <h1 className="text-xl font-bold text-ink">Lien incomplet</h1>
            <p className="mt-2 text-sm text-ink-mute">Utilisez le lien présent dans l’e-mail, ou écrivez-nous à support@tembas.com.</p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-ink">Ne plus recevoir ces rappels</h1>
            <p className="mt-2 text-sm text-ink-mute">Nous ne vous enverrons plus d’e-mail de rappel quand une commande n’est pas finalisée.</p>
            <button
              type="button"
              onClick={confirm}
              disabled={state === 'loading'}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl2 bg-brand px-4 py-3 text-sm font-bold text-white disabled:opacity-60"
            >
              {state === 'loading' && <SpinnerGap size={16} className="animate-spin" />}
              Confirmer
            </button>
            {state === 'error' && (
              <p role="alert" className="mt-3 text-sm text-red-600">Le lien n’est plus valide. Écrivez-nous à support@tembas.com et nous nous en occupons.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
