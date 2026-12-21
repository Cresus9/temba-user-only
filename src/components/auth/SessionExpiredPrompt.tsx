import { Link, useLocation } from 'react-router-dom';
import { ClockCounterClockwise } from '@phosphor-icons/react';

export default function SessionExpiredPrompt() {
  const location = useLocation();
  const redirectTo = `${location.pathname}${location.search}`;

  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md rounded-xl2 border border-line bg-white p-6 text-center shadow-card">
        <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-full bg-brand-50">
          <ClockCounterClockwise size={24} className="text-brand" />
        </div>
        <p className="eyebrow !mb-2">Compte</p>
        <h1 className="font-display text-[24px] font-bold text-ink">Votre session a expiré</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
          Reconnectez-vous pour retrouver vos billets, votre historique et votre profil.
        </p>
        <Link
          to="/login"
          state={{ redirectTo }}
          className="btn btn-primary mt-5 inline-flex h-11 w-full items-center justify-center"
        >
          Se reconnecter
        </Link>
      </div>
    </div>
  );
}
