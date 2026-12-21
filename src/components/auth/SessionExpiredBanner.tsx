import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export default function SessionExpiredBanner({
  guestCheckout = false,
}: {
  guestCheckout?: boolean;
}) {
  const { sessionExpired } = useAuth();
  const location = useLocation();

  if (!sessionExpired) return null;

  const redirectTo = `${location.pathname}${location.search}`;

  return (
    <div
      className="rounded-xl2 border border-line bg-cream px-3.5 py-2.5 text-[13px] text-ink-2"
      data-testid="session-expired-banner"
      role="status"
    >
      <span>Votre session a expiré</span>
      <span className="text-ink-mute"> · </span>
      <Link to="/login" state={{ redirectTo }} className="font-semibold text-brand hover:text-brand-700">
        Se reconnecter
      </Link>
      {guestCheckout ? (
        <span className="mt-1 block text-[12px] text-ink-mute">Achat possible sans compte</span>
      ) : null}
    </div>
  );
}
