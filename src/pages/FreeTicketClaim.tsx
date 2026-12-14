import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  CheckCircle,
  EnvelopeSimple,
  Phone,
  Ticket,
  WarningCircle,
  Camera,
  SpinnerGap,
} from '@phosphor-icons/react';
import PageSEO from '../components/SEO/PageSEO';
import CountryCodeSelector from '../components/CountryCodeSelector';
import TicketPass from '../components/design/TicketPass';
import StoreBadges from '../components/design/StoreBadges';
import { isValidPhone } from '../utils/phoneValidation';
import { formatCalendarDate, formatEventTime } from '../utils/formatters';
import { ticketQrPayload } from '../utils/ticketService';
import { persistGuestWallet } from '../services/guestTicketService';
import {
  claimFreeTicket,
  fetchFreeClaimStatus,
  type FreeClaimEvent,
  type FreeClaimResult,
  type FreeClaimStatusResult,
} from '../services/freeTicketClaimService';

type Channel = 'phone' | 'email';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const labelClass = 'block text-[11px] font-bold uppercase tracking-[0.18em] text-ink-mute mb-2';
const inputBase =
  'block w-full py-2.5 text-[14px] text-ink placeholder:text-ink-mute/70 bg-paper border border-line rounded-xl2 focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-colors';

function EventHeader({ event }: { event: FreeClaimEvent }) {
  const date = formatCalendarDate(event.date);
  const time = formatEventTime(event.time);
  const place = [event.venue, event.city].filter(Boolean).join(', ') || event.location || '';
  return (
    <div className="mb-5 overflow-hidden rounded-xl2 border border-line bg-paper shadow-card">
      {event.image_url ? (
        <img src={event.image_url} alt={event.title} className="h-44 w-full object-cover" loading="eager" />
      ) : null}
      <div className="p-4">
        <p className="eyebrow !mb-1">Billet offert</p>
        <h1
          className="text-[20px] font-extrabold leading-tight text-ink"
          style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
        >
          {event.title}
        </h1>
        <p className="mt-2 text-[14px] text-ink-2">
          {date}
          {time ? ` · ${time}` : ''}
        </p>
        {place ? <p className="text-[14px] text-ink-mute">{place}</p> : null}
      </div>
    </div>
  );
}

function Notice({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: 'info' | 'warn';
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  const Icon = tone === 'warn' ? WarningCircle : CheckCircle;
  return (
    <div className="rounded-xl2 border border-line bg-paper p-5 text-center shadow-card">
      <Icon size={32} weight="fill" className={`mx-auto mb-2 ${tone === 'warn' ? 'text-ink-mute' : 'text-brand'}`} />
      <h2 className="text-[17px] font-bold text-ink">{title}</h2>
      {children ? <p className="mx-auto mt-1.5 max-w-sm text-[14px] leading-relaxed text-ink-mute">{children}</p> : null}
      {action ? <div className="mt-4 flex flex-col items-center gap-2">{action}</div> : null}
    </div>
  );
}

export default function FreeTicketClaim() {
  const { slug = '' } = useParams<{ slug: string }>();
  const [info, setInfo] = useState<FreeClaimStatusResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [channel, setChannel] = useState<Channel>('phone');
  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState('+226');
  const [localNumber, setLocalNumber] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState(''); // honeypot, hidden from people
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<FreeClaimResult | null>(null);

  const fullPhone = `${countryCode}${localNumber.replace(/\s/g, '')}`;

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setLoadError(null);
    fetchFreeClaimStatus(slug)
      .then((data) => {
        if (!cancelled) setInfo(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = 'Entrez votre nom complet.';
    if (channel === 'phone' && !isValidPhone(fullPhone)) next.phone = 'Ce numéro n’est pas valide.';
    if (channel === 'email' && !EMAIL_RE.test(email.trim())) next.email = 'Cet e-mail n’est pas valide.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setBusy(true);
    try {
      const res = await claimFreeTicket({
        slug,
        name: name.trim(),
        ...(channel === 'phone' ? { phone: fullPhone } : { email: email.trim() }),
        website,
      });
      if (res.status === 'invalid' && res.fieldErrors) {
        setErrors(res.fieldErrors);
        return;
      }
      if (res.status === 'created' && res.token && res.orderId) {
        persistGuestWallet({
          token: res.token,
          orderId: res.orderId,
          email: channel === 'email' ? email.trim() : undefined,
          phone: channel === 'phone' ? fullPhone : undefined,
        });
      }
      setResult(res);
    } catch (err) {
      setResult({ status: 'error', error: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const seo = (
    <PageSEO
      title="Recevoir mon billet offert"
      description="Recevez votre billet offert pour l’événement. Sans compte : votre nom et votre téléphone ou e-mail."
      robots="noindex, nofollow"
    />
  );

  const shell = (children: React.ReactNode) => (
    <div className="min-h-[80vh] bg-cream bg-grain">
      {seo}
      <div className="mx-auto max-w-md px-4 py-8">{children}</div>
    </div>
  );

  if (loadError) {
    return shell(
      <Notice tone="warn" title="Service indisponible" action={<button type="button" className="btn btn-ink h-11" onClick={() => window.location.reload()}>Réessayer</button>}>
        {loadError}
      </Notice>,
    );
  }

  if (!info) {
    return shell(
      <div className="grid place-items-center py-24">
        <SpinnerGap size={28} className="animate-spin text-brand" />
      </div>,
    );
  }

  if (info.status === 'not_found') {
    return shell(
      <Notice tone="warn" title="Événement introuvable" action={<Link to="/events" className="btn btn-ink h-11">Voir les événements</Link>}>
        Ce lien n’est pas valide.
      </Notice>,
    );
  }

  const event = info.event;
  const eventLink = event?.slug ? `/e/${event.slug}` : '/events';

  // Success: QR on screen
  if (result?.status === 'created' && result.ticketId && result.event) {
    const ev = result.event;
    return shell(
      <div className="space-y-5">
        <div className="text-center">
          <CheckCircle size={36} weight="fill" className="mx-auto mb-2 text-brand" />
          <h1
            className="text-[22px] font-extrabold text-ink"
            style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
          >
            Votre billet est prêt
          </h1>
          <p className="mt-1 text-[14px] text-ink-mute">Présentez ce QR à l’entrée. 1 QR = 1 personne.</p>
        </div>

        <div className="flex justify-center">
          <TicketPass
            eventTitle={ev.title}
            eventDate={ev.date}
            eventTime={ev.time}
            venue={ev.venue || ev.location}
            city={ev.city}
            holder={result.holder}
            categoryName={ev.ticketName}
            tier="free"
            qrValue={ticketQrPayload(result.ticketId)}
            ticketCode={result.ticketId.slice(0, 8).toUpperCase()}
            orderCode={(result.orderId || '').slice(0, 8).toUpperCase()}
          />
        </div>

        <div className="rounded-xl2 border border-line bg-paper p-4 text-[14px] text-ink-2">
          <p className="flex items-start gap-2 font-semibold text-ink">
            <Camera size={20} className="mt-0.5 shrink-0 text-brand" />
            Enregistrez cette page ou faites une capture d’écran de votre QR.
          </p>
          {channel === 'email' && result.emailSent ? (
            <p className="mt-2 flex items-start gap-2">
              <EnvelopeSimple size={20} className="mt-0.5 shrink-0 text-brand" />
              Votre billet vous a aussi été envoyé par e-mail ({email.trim()}).
            </p>
          ) : null}
          {channel === 'email' && !result.emailSent ? (
            <p className="mt-2 text-ink-mute">L’e-mail n’a pas pu partir. Gardez ce QR ou ouvrez votre billet avec le lien ci-dessous.</p>
          ) : null}
          {channel === 'phone' ? (
            <p className="mt-2 text-ink-mute">
              Vous pouvez le retrouver plus tard avec ce numéro sur tembas.com/find-tickets.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col items-center gap-3">
          {result.token ? (
            <Link to={`/guest/tickets/${result.token}`} className="btn btn-ink h-11 w-full">
              Ouvrir mon billet
            </Link>
          ) : null}
          <p className="text-center text-[13px] text-ink-mute">
            Téléchargez l’application Temba pour garder votre billet, même sans réseau. Créez un compte avec le même{' '}
            {channel === 'phone' ? 'numéro' : 'e-mail'} pour le retrouver dedans.
          </p>
          <StoreBadges />
        </div>
      </div>,
    );
  }

  const stateBanner = (() => {
    const status = result?.status && result.status !== 'created' ? result.status : info.status;
    switch (status) {
      case 'exhausted':
        return (
          <Notice
            tone="warn"
            title="Tous les billets offerts ont été distribués"
            action={<Link to={eventLink} className="btn btn-ink h-11">Acheter un billet</Link>}
          >
            Il reste des places à la vente sur la page de l’événement.
          </Notice>
        );
      case 'closed':
        return (
          <Notice
            tone="warn"
            title="Les billets offerts ne sont pas disponibles"
            action={<Link to={eventLink} className="btn btn-ink h-11">Voir l’événement</Link>}
          >
            Cette distribution est terminée ou n’a pas encore commencé.
          </Notice>
        );
      case 'already_claimed':
        return (
          <Notice
            tone="warn"
            title="Un billet a déjà été retiré avec ce contact"
            action={<Link to="/find-tickets" className="btn btn-ink h-11">Retrouver mon billet</Link>}
          >
            Il y a un billet offert par numéro ou e-mail. Retrouvez le vôtre avec le même numéro ou e-mail.
          </Notice>
        );
      case 'already_reserved':
        return (
          <Notice
            tone="warn"
            title="Un billet vous est déjà réservé"
            action={<Link to="/signup" className="btn btn-ink h-11">Créer mon compte</Link>}
          >
            Créez un compte avec ce numéro ou cet e-mail : votre billet apparaîtra dans « Mes billets ».
          </Notice>
        );
      case 'rate_limited':
        return (
          <Notice tone="warn" title="Trop de tentatives">
            Patientez quelques minutes avant de réessayer.
          </Notice>
        );
      case 'error':
        return (
          <Notice tone="warn" title="Une erreur est survenue">
            {result?.error || 'Réessayez dans un instant.'}
          </Notice>
        );
      default:
        return null;
    }
  })();

  const formOpen = info.status === 'open' && !(result && ['exhausted', 'closed', 'already_claimed', 'already_reserved'].includes(result.status));

  return shell(
    <>
      {event ? <EventHeader event={event} /> : null}

      {formOpen && typeof info.remaining === 'number' ? (
        <p className="mb-4 flex items-center justify-center gap-2 rounded-xl2 border border-line bg-paper px-4 py-2.5 text-[14px] font-semibold text-ink">
          <Ticket size={18} className="text-brand" />
          {info.remaining.toLocaleString('fr-FR')} billet{info.remaining > 1 ? 's' : ''} offert{info.remaining > 1 ? 's' : ''} restant{info.remaining > 1 ? 's' : ''}
        </p>
      ) : null}

      {stateBanner ? <div className="mb-5">{stateBanner}</div> : null}

      {formOpen ? (
        <form onSubmit={submit} noValidate className="space-y-4 rounded-xl2 border border-line bg-paper p-5 shadow-card">
          <div>
            <h2 className="text-[17px] font-bold text-ink">Recevez votre billet offert</h2>
            <p className="mt-1 text-[13px] text-ink-mute">Sans compte. Un billet par personne.</p>
          </div>

          <div>
            <label htmlFor="claim-name" className={labelClass}>Nom complet</label>
            <input
              id="claim-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Prénom et nom"
              className={`${inputBase} h-11 px-3`}
              autoComplete="name"
              maxLength={80}
            />
            {errors.name ? <p className="mt-1.5 text-[12px] font-semibold text-red-600">{errors.name}</p> : null}
          </div>

          <div>
            <p className={labelClass}>Où recevoir votre billet</p>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl2 border border-line bg-cream p-1">
              {(['phone', 'email'] as Channel[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setChannel(c);
                    setErrors({});
                  }}
                  className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] font-bold transition-all ${
                    channel === c ? 'bg-paper text-brand shadow-card ring-1 ring-line' : 'text-ink-mute hover:text-ink'
                  }`}
                >
                  {c === 'phone' ? <Phone size={16} /> : <EnvelopeSimple size={16} />}
                  {c === 'phone' ? 'Téléphone' : 'E-mail'}
                </button>
              ))}
            </div>
          </div>

          {channel === 'phone' ? (
            <div>
              <label htmlFor="claim-phone" className={labelClass}>Numéro de téléphone</label>
              <div className="flex">
                <CountryCodeSelector value={countryCode} onChange={setCountryCode} />
                <input
                  id="claim-phone"
                  type="tel"
                  inputMode="tel"
                  value={localNumber}
                  onChange={(e) => setLocalNumber(e.target.value.replace(/[^\d\s]/g, ''))}
                  placeholder="70 00 00 00"
                  className={`${inputBase} h-11 rounded-l-none px-3 tabular-nums`}
                  autoComplete="tel-national"
                />
              </div>
              {errors.phone ? <p className="mt-1.5 text-[12px] font-semibold text-red-600">{errors.phone}</p> : null}
            </div>
          ) : (
            <div>
              <label htmlFor="claim-email" className={labelClass}>Adresse e-mail</label>
              <input
                id="claim-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nom@exemple.com"
                className={`${inputBase} h-11 px-3`}
                autoComplete="email"
              />
              {errors.email ? <p className="mt-1.5 text-[12px] font-semibold text-red-600">{errors.email}</p> : null}
              <p className="mt-1.5 text-[12px] text-ink-mute">Votre billet vous sera aussi envoyé par e-mail.</p>
            </div>
          )}

          {errors.contact ? <p className="text-[12px] font-semibold text-red-600">{errors.contact}</p> : null}

          {/* Honeypot: invisible to people, bots fill it. */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
            <label>
              Site web
              <input type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand text-[15px] font-bold text-paper disabled:opacity-50"
          >
            {busy ? <SpinnerGap size={18} className="animate-spin" /> : <Ticket size={18} weight="fill" />}
            Recevoir mon billet
          </button>

          <p className="text-center text-[12px] leading-relaxed text-ink-mute">
            En continuant, vous acceptez que Temba vous envoie votre billet et les informations utiles sur l’événement.
          </p>
        </form>
      ) : null}
    </>,
  );
}
