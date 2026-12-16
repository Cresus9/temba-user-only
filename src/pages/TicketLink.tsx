import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  CheckCircle,
  ChatText,
  Info,
  LockSimple,
  MagnifyingGlass,
  Spinner,
  Ticket,
  UserCircle,
  WarningCircle,
} from '@phosphor-icons/react';
import TicketsDesk, { type DeskTicket } from '../components/design/TicketsDesk';
import PageSEO from '../components/SEO/PageSEO';
import { useAuth } from '../context/AuthContext';
import {
  claimTicketLink,
  loadTicketLink,
  type TicketLinkPayload,
  type TicketLinkResult,
} from '../services/ticketLinkService';
import { generateTicketPNG, ticketQrPayload } from '../utils/ticketService';
import { formatCalendarDate, parseLocalDate } from '../utils/formatters';

const SUPPORT_WA = 'https://wa.me/22674750815';

/** Keeps the token out of the Referer sent to image hosts and third parties. */
function useNoReferrer() {
  useEffect(() => {
    let meta = document.head.querySelector<HTMLMetaElement>('meta[name="referrer"]');
    const previous = meta?.content ?? null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'referrer';
      document.head.appendChild(meta);
    }
    meta.content = 'no-referrer';
    return () => {
      if (!meta) return;
      if (previous === null) meta.remove();
      else meta.content = previous;
    };
  }, []);
}

function HelpCard() {
  return (
    <div className="rounded-2xl border border-line bg-white p-4 text-left">
      <p className="font-semibold">Besoin d’aide ?</p>
      <p className="text-[13px] text-ink-2">WhatsApp +226 74 75 08 15 · support@tembas.com</p>
      <a href={SUPPORT_WA} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex font-semibold text-brand">
        Écrire sur WhatsApp
      </a>
    </div>
  );
}

export function TicketLinkInvalid() {
  return (
    <div className="min-h-[80vh] bg-surf px-5 py-12">
      <PageSEO title="Lien indisponible" robots="noindex, nofollow" canonicalUrl="https://tembas.com/find-tickets" />
      <div className="mx-auto max-w-md text-center">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-line bg-white text-ink-2">
          <WarningCircle size={30} />
        </span>
        <p className="mt-5 text-[12px] font-bold uppercase tracking-[0.12em] text-ink-3">Lien indisponible</p>
        <h1 className="mt-2 font-display text-[28px] font-bold tracking-tight text-ink">Ce lien n’est plus valide</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          Il a peut-être expiré ou été remplacé. Retrouvez vos billets avec le téléphone ou l’e-mail utilisé lors de l’achat.
        </p>
        <div className="mt-6 flex flex-col gap-3">
          <Link to="/find-tickets" className="btn btn-primary h-11 w-full">
            <MagnifyingGlass size={18} /> Retrouver mes billets
          </Link>
          <Link to="/profile/my-tickets" className="btn btn-secondary h-11 w-full">
            <Ticket size={18} /> Voir dans Mes billets
          </Link>
        </div>
        <div className="mt-10">
          <HelpCard />
        </div>
      </div>
    </div>
  );
}

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={'rounded-2xl border border-line bg-surf p-5 ' + className}>{children}</div>;
}

function ResultSaved({ count, eventTitle, onBack }: { count: number; eventTitle: string; onBack: () => void }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-5 text-center" data-testid="ticket-link-saved">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#E7F6EF] text-[#0B7A52]">
        <CheckCircle size={28} />
      </span>
      <p className="mt-3 font-display text-[20px] font-bold">Billets enregistrés</p>
      <p className="mx-auto mt-1 max-w-sm text-[14px] text-ink-2">
        {count > 1 ? 'Vos ' + count + ' billets' : 'Votre billet'} du {eventTitle} {count > 1 ? 'sont' : 'est'} maintenant dans Mes billets.
      </p>
      <Link to="/profile/my-tickets" className="btn btn-primary mt-4 h-11 w-full">
        <Ticket size={18} /> Voir dans Mes billets
      </Link>
      <button type="button" onClick={onBack} className="btn btn-secondary mt-2 h-11 w-full">Revenir à mes billets</button>
    </div>
  );
}

function ResultMismatch({ onBack, onSwitch }: { onBack: () => void; onSwitch: () => void }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-5 text-center" data-testid="ticket-link-mismatch">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#FFF4DC] text-[#B7791F]">
        <Info size={28} />
      </span>
      <p className="mt-3 font-display text-[20px] font-bold">Ces billets ne peuvent pas être ajoutés à ce compte</p>
      <p className="mx-auto mt-1 max-w-sm text-[14px] text-ink-2">
        Le téléphone ou l’e-mail de ce compte ne correspond pas à celui utilisé lors de l’achat. Vous pouvez toujours consulter les billets et présenter les QR codes à l’entrée.
      </p>
      <button type="button" onClick={onBack} className="btn btn-secondary mt-4 h-11 w-full">Revenir aux billets</button>
      <button type="button" onClick={onSwitch} className="mt-3 text-[13px] font-semibold text-brand">Ce sont vos billets ? Changez de compte</button>
    </div>
  );
}

export default function TicketLink() {
  const { token = '' } = useParams<{ token: string }>();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated, user, logout } = useAuth();
  const [data, setData] = useState<TicketLinkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [result, setResult] = useState<{ kind: 'saved'; count: number } | { kind: 'mismatch' } | null>(null);
  const wantsSave = params.get('enregistrer') === '1';
  useNoReferrer();

  const load = useCallback(async () => {
    try {
      setError(null);
      setData(await loadTicketLink(token));
    } catch (err) {
      setError((err instanceof Error && err.message) || 'Impossible de charger les billets. Réessayez.');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load, user?.id]);

  const payload = data && data.found ? (data as TicketLinkPayload) : null;

  // Back from the login with ?enregistrer=1 and a different phone/e-mail: answer B right away.
  useEffect(() => {
    if (payload && wantsSave && payload.viewer === 'other_account' && payload.claim === 'mismatch' && !result) {
      setResult({ kind: 'mismatch' });
    }
  }, [payload, wantsSave, result]);

  const clearSave = () => {
    const next = new URLSearchParams(params);
    next.delete('enregistrer');
    setParams(next, { replace: true });
  };

  const goLogin = (save: boolean) =>
    navigate('/login', {
      state: {
        redirectTo: '/t/' + token + (save ? '?enregistrer=1' : ''),
        ticketLinkSave: save ? { eventTitle: payload?.event.title || '' } : undefined,
      },
    });

  const switchAccount = async () => {
    try {
      await logout();
    } catch {
      /* the login page still opens */
    }
    goLogin(true);
  };

  const confirmClaim = async () => {
    setClaiming(true);
    try {
      const out = await claimTicketLink(token);
      if (out.result === 'claimed') {
        setResult({ kind: 'saved', count: out.count });
        await load();
      } else if (out.result === 'already_owner') {
        setResult({ kind: 'saved', count: payload?.tickets.length || 0 });
      } else if (out.result === 'mismatch') {
        setResult({ kind: 'mismatch' });
      } else if (out.result === 'unauthenticated') {
        goLogin(true);
      } else {
        toast.error('Ces billets ne peuvent pas être enregistrés.');
      }
    } catch (err) {
      toast.error((err instanceof Error && err.message) || 'Enregistrement impossible. Réessayez.');
    } finally {
      setClaiming(false);
      clearSave();
    }
  };

  const desk: DeskTicket[] = useMemo(() => {
    if (!payload) return [];
    return payload.tickets.map((t) => ({
      id: t.id ?? 'billet-' + t.key,
      eventTitle: payload.event.title || 'Événement',
      eventDate: t.event_date,
      eventTime: t.event_time,
      venue: payload.event.venue || payload.event.location,
      city: payload.event.city,
      holder: payload.holder,
      categoryName: t.ticket_type_name,
      price: t.price,
      // Same generator as the booking page, Mes billets and the guest page: the door scanner reads it.
      // A scanned / transferred / cancelled ticket gets a blurred decoy that no scanner accepts (not a ticket id).
      qrValue: t.id ? ticketQrPayload(t.id) : 'TEMBA-BILLET-INDISPONIBLE',
      ticketCode: t.code,
      orderCode: payload.orderRef,
      state: t.state,
      image: payload.event.image_url,
    }));
  }, [payload]);

  if (!data && !error) {
    return (
      <div className="grid min-h-[80vh] place-items-center bg-surf px-4">
        <PageSEO title="Vos billets" robots="noindex, nofollow" canonicalUrl="https://tembas.com/find-tickets" />
        <div className="space-y-3 text-center">
          <Spinner size={28} className="mx-auto animate-spin text-brand" />
          <p className="text-[14px] text-ink-3">Chargement de vos billets…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="grid min-h-[80vh] place-items-center bg-surf px-5">
        <PageSEO title="Vos billets" robots="noindex, nofollow" canonicalUrl="https://tembas.com/find-tickets" />
        <div className="max-w-md text-center">
          <p className="text-[15px] text-ink-2">{error}</p>
          <button type="button" onClick={() => void load()} className="btn btn-primary mt-4 h-11 px-6">Réessayer</button>
        </div>
      </div>
    );
  }

  if (!payload) return <TicketLinkInvalid />;

  const eventTitle = payload.event.title || 'Événement';
  const validCount = payload.tickets.filter((t) => t.state === 'valid').length;

  const handleDownload = async () => {
    try {
      setDownloading(true);
      const els = document.querySelectorAll('[data-ticket]');
      for (let i = 0; i < els.length; i++) {
        const png = await generateTicketPNG(els[i] as HTMLElement);
        const url = URL.createObjectURL(png);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'billet-temba-' + eventTitle.replace(/\s+/g, '-') + '-' + (i + 1) + '.png';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      toast.success('Billets téléchargés');
    } catch {
      toast.error('Échec du téléchargement');
    } finally {
      setDownloading(false);
    }
  };

  const handleCalendar = () => {
    const day = String(payload.tickets[0]?.event_date || payload.event.date || '').split('T')[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const start = parseLocalDate(day);
    const time = String(payload.tickets[0]?.event_time || payload.event.time || '').match(/(\d{2}):(\d{2})/);
    if (time) start.setHours(Number(time[1]), Number(time[2]));
    const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
    window.open(
      'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(eventTitle) + '&dates=' + fmt(start) + '/' + fmt(end),
      '_blank',
      'noopener,noreferrer',
    );
  };

  let accountCard: ReactNode = null;
  if (result?.kind === 'saved') {
    accountCard = <ResultSaved count={result.count} eventTitle={eventTitle} onBack={() => setResult(null)} />;
  } else if (result?.kind === 'mismatch') {
    accountCard = <ResultMismatch onBack={() => { setResult(null); clearSave(); }} onSwitch={switchAccount} />;
  } else if (payload.orderCancelled) {
    accountCard = (
      <Card className="bg-white">
        <p className="font-semibold">Commande annulée</p>
        <p className="mt-1 text-[14px] text-ink-2">Cette commande a été annulée ou remboursée. Ses billets ne permettent plus d’entrer.</p>
        <a href={SUPPORT_WA} target="_blank" rel="noopener noreferrer" className="btn btn-secondary mt-3 h-11 w-full">
          <ChatText size={18} /> Contacter le support
        </a>
      </Card>
    );
  } else if (payload.viewer === 'owner') {
    accountCard = (
      <Card>
        <p className="flex items-center gap-2 font-semibold"><CheckCircle size={20} className="text-[#0B7A52]" /> Ces billets sont dans votre compte</p>
        <p className="mt-1 text-[14px] text-ink-2">Retrouvez-les à tout moment dans Mes billets, même sans ce lien.</p>
        <Link to="/profile/my-tickets" className="btn btn-secondary mt-4 h-11 w-full bg-white">
          <Ticket size={18} /> Voir dans Mes billets
        </Link>
      </Card>
    );
  } else if (payload.viewer === 'other_account') {
    accountCard = (
      <Card>
        <p className="flex items-start gap-2 font-semibold"><UserCircle size={22} className="shrink-0" /> Vous consultez ces billets en tant qu’invité</p>
        <p className="mt-1 text-[14px] text-ink-2">
          Ce compte n’est pas celui utilisé pour l’achat. Vous pouvez présenter les QR codes à l’entrée, mais ces billets ne seront pas ajoutés à ce compte.
        </p>
        {payload.claim === 'match' ? (
          <button type="button" onClick={() => setParams({ enregistrer: '1' }, { replace: true })} className="btn btn-ink mt-4 h-11 w-full">
            Enregistrer dans mon compte
          </button>
        ) : null}
        <button type="button" onClick={switchAccount} className="mt-3 text-[13px] font-semibold text-brand">Ce sont vos billets ? Changez de compte</button>
      </Card>
    );
  } else {
    accountCard = (
      <Card className="text-center">
        <p className="font-semibold">Garder ces billets sur votre compte</p>
        <p className="mx-auto mt-1 max-w-md text-[14px] text-ink-2">
          {payload.claimable
            ? 'Connectez-vous avec le même téléphone ou e-mail que lors de l’achat pour les enregistrer et les retrouver partout.'
            : 'Ces billets sont déjà sur un compte Temba. Connectez-vous pour les retrouver dans Mes billets.'}
        </p>
        <button type="button" onClick={() => goLogin(payload.claimable)} className="btn btn-ink mt-4 h-11 w-full">
          {payload.claimable ? 'Connectez-vous pour l’enregistrer' : 'Se connecter'}
        </button>
      </Card>
    );
  }

  const showSheet = wantsSave && !result && payload.viewer === 'other_account' && payload.claim === 'match' && isAuthenticated;

  return (
    <>
      <PageSEO
        title={'Vos billets – ' + eventTitle}
        description="Vos billets Temba. Présentez le QR code à l’entrée."
        robots="noindex, nofollow"
        canonicalUrl="https://tembas.com/find-tickets"
      />
      <TicketsDesk
        tickets={desk}
        statusLabel={payload.orderCancelled ? 'Commande annulée' : 'Commande confirmée'}
        intro="Présentez le QR code de chaque billet à l’entrée."
        hideShare
        hideTotal
        hideAppBand
        staticValidBadge
        listHint="Un QR par personne"
        downloadLabel={downloading ? '…' : 'Télécharger'}
        onDownload={validCount ? handleDownload : undefined}
        onCalendar={handleCalendar}
        asideExtra={
          <div className="rounded-2xl border border-line bg-white p-[18px]">
            <p className="font-display text-[16px] font-bold">L’application Temba</p>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">Vos billets, même sans réseau. Disponible sur iPhone et Android.</p>
          </div>
        }
        afterTickets={
          <div className="flex flex-col gap-4">
            {accountCard}
            <p className="flex items-start gap-2 text-[13px] text-ink-3">
              <LockSimple size={16} className="mt-0.5 shrink-0" />
              Ce lien est personnel : toute personne qui l’ouvre peut voir vos QR codes. Ne le partagez qu’avec vos invités.
            </p>
          </div>
        }
      />
      {showSheet ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#03061E]/40 md:items-center" role="dialog" aria-modal="true" aria-label="Enregistrer ces billets">
          <div className="w-full max-w-[480px] rounded-t-[24px] bg-white p-5 pb-7 md:rounded-[24px]">
            <span className="mx-auto mb-4 block h-1 w-10 rounded-full bg-line md:hidden" />
            <span className="grid h-12 w-12 place-items-center rounded-full bg-[#ECECFD] text-brand"><Ticket size={24} /></span>
            <p className="mt-4 font-display text-[22px] font-bold leading-tight">Enregistrer ces billets dans votre compte ?</p>
            <p className="mt-2 text-[14px] text-ink-2">
              Votre compte correspond au téléphone ou à l’e-mail utilisé lors de l’achat. {payload.tickets.length > 1 ? 'Les ' + payload.tickets.length + ' billets' : 'Le billet'} du {eventTitle} {payload.tickets.length > 1 ? 'seront ajoutés' : 'sera ajouté'} à Mes billets.
            </p>
            <div className="mt-4 flex items-center gap-3 rounded-xl border border-line p-3">
              {payload.event.image_url ? <img src={payload.event.image_url} alt="" className="h-12 w-16 rounded-md object-cover" /> : null}
              <div className="min-w-0">
                <p className="truncate font-semibold">{eventTitle}</p>
                <p className="text-[13px] text-ink-3">
                  {payload.event.date ? formatCalendarDate(payload.tickets[0]?.event_date || payload.event.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' : ''}
                  Commande <span className="font-mono">{payload.orderRef}</span>
                </p>
              </div>
            </div>
            <button type="button" disabled={claiming} onClick={confirmClaim} className="btn btn-primary mt-5 h-11 w-full">
              {claiming ? 'Enregistrement…' : 'Enregistrer dans mon compte'}
            </button>
            <button type="button" disabled={claiming} onClick={clearSave} className="btn btn-secondary mt-2 h-11 w-full">Plus tard</button>
          </div>
        </div>
      ) : null}
    </>
  );
}
