import { FormEvent, type UIEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CalendarBlank,
  CalendarDots,
  CaretDown,
  CaretLeft,
  CaretRight,
  ChartLineUp,
  Coins,
  Confetti,
  DeviceMobile,
  FilmSlate,
  MagnifyingGlass,
  Moon,
  MusicNotes,
  QrCode,
  Scan,
  SealCheck,
  TreePalm,
  WhatsappLogo,
} from '@phosphor-icons/react';
import { useEvents } from '../context/EventContext';
import PageSEO, { TEMBA_OG_IMAGE } from '../components/SEO/PageSEO';
import DomePattern from '../components/design/DomePattern';
import AppBand from '../components/design/AppBand';
import HomeRails from '../components/events/HomeRails';
import { type QuickFilterState } from '../components/events/QuickFilters';
import { useEventSchedule } from '../hooks/useEventSchedule';
import { shortPlace } from '../utils/eventGeo';
import { formatCalendarDate, formatEventTime } from '../utils/formatters';
import { FeaturedHeroPrice } from '../components/events/EventCardPrice';
import { eventPublicPath } from '../utils/eventPath';
import { dedupeEvents } from '../utils/eventDisplay';
import { selectHomeHeroEvents } from '../utils/homeFeed';
import FlyerFrame from '../components/events/FlyerFrame';
import { useTx } from '../context/TranslationContext';
import {
  ALL_CITIES,
  browserTimeZone,
  hasNewYorkEvents,
  homeCityOptions,
  readSavedHomeCity,
  resolveInitialHomeCity,
  saveHomeCity,
} from '../utils/homeCity';
const CHIP = [
  { kind: 'concert' as const, label: 'Concerts', icon: MusicNotes, to: '/events?category=concerts' },
  { kind: 'festival' as const, label: 'Festivals', icon: Confetti, to: '/events?category=festivals' },
  { kind: 'cinema' as const, label: 'Cinéma', icon: FilmSlate, to: '/events?category=cinema' },
  { kind: 'attraction' as const, label: 'Attractions', icon: TreePalm, to: '/attractions' },
];

export default function Home() {
  const tx = useTx();
  const navigate = useNavigate();
  const { filteredEvents, loading } = useEvents();
  const { spans, kinds, permanent, running, ready } = useEventSchedule(filteredEvents ?? []);
  // Saved manual pick wins; US-timezone visitors get New York (or all cities when none
  // are listed yet); everyone else keeps Ouagadougou.
  const [savedCity] = useState(() => readSavedHomeCity());
  const [visitorTimeZone] = useState(() => browserTimeZone());
  const initialCity = resolveInitialHomeCity({ saved: savedCity, timeZone: visitorTimeZone, eventsLoaded: false, hasNewYork: false });
  const [filters, setFilters] = useState<QuickFilterState>({
    city: initialCity,
    tonight: false,
    weekend: false,
    free: false,
  });

  const [query, setQuery] = useState('');
  const [where, setWhere] = useState(initialCity === ALL_CITIES ? '' : initialCity);
  const cityTouched = useRef(false);
  const [when, setWhen] = useState('');
  const [slide, setSlide] = useState(0);
  const featuredScroller = useRef<HTMLDivElement>(null);
  const whenLabel =
    when === 'today' ? tx('Ce soir') : when === 'weekend' ? tx('Ce week-end') : when === 'week' ? tx('Cette semaine') : tx('Toutes les dates');

  const cities = useMemo(() => {
    const set = new Set<string>(['New York']);
    (filteredEvents ?? []).forEach((event) => {
      if (event.city) set.add(event.city);
    });
    return [...set].sort((a, b) => a.localeCompare(b, 'fr'));
  }, [filteredEvents]);

  const eventsLoaded = !loading && filteredEvents != null;
  const newYorkListed = useMemo(() => hasNewYorkEvents(filteredEvents ?? []), [filteredEvents]);
  useEffect(() => {
    if (savedCity || cityTouched.current || !eventsLoaded) return;
    const next = resolveInitialHomeCity({ saved: null, timeZone: visitorTimeZone, eventsLoaded: true, hasNewYork: newYorkListed });
    setFilters((prev) => (prev.city === next ? prev : { ...prev, city: next }));
    setWhere(next === ALL_CITIES ? '' : next);
  }, [savedCity, visitorTimeZone, eventsLoaded, newYorkListed]);

  const cityOptions = useMemo(() => homeCityOptions(filteredEvents ?? []), [filteredEvents]);
  const pickCity = (city: string) => {
    cityTouched.current = true;
    setFilters((prev) => ({ ...prev, city }));
    saveHomeCity(city);
  };
  const pickWhere = (city: string) => {
    cityTouched.current = true;
    setWhere(city);
    saveHomeCity(city || ALL_CITIES);
  };

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    const params = new URLSearchParams();
    if (query.trim()) params.set('query', query.trim());
    if (where) params.set('location', where);
    if (when) params.set('date', when);
    navigate(`/events${params.toString() ? `?${params}` : ''}`);
  };

  const featured = useMemo(
    () => selectHomeHeroEvents(filteredEvents ?? [], running, permanent, spans),
    [filteredEvents, running, permanent, spans],
  );

  const goToSlide = (next: number) => {
    if (featured.length === 0) return;
    const i = ((next % featured.length) + featured.length) % featured.length;
    setSlide(i);
    const el = featuredScroller.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  };

  const onFeaturedScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (!el.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    setSlide((n) => (i >= 0 && i < featured.length && i !== n ? i : n));
  };

  const featuredKind = (event: (typeof featured)[number]) => (
    event.is_permanent
      ? 'Attraction'
      : kinds.get(event.id) === 'concert'
        ? 'Concert · Musique'
        : kinds.get(event.id) === 'festival'
          ? 'Festival'
          : kinds.get(event.id) === 'cinema'
            ? 'Cinéma'
            : 'Événement'
  );
  const categoryCounts = useMemo(() => {
    const counts = { concert: 0, festival: 0, cinema: 0, attraction: permanent.length };
    (filteredEvents ?? []).forEach((event) => {
      const kind = kinds.get(event.id);
      if (kind === 'concert' || kind === 'festival' || kind === 'cinema') counts[kind] += 1;
    });
    return counts;
  }, [filteredEvents, kinds, permanent.length]);

  return (
    <div className="min-w-0 bg-white">
      <PageSEO
        title={tx("Temba — billetterie en FCFA")}
        description="Concerts, festivals et spectacles à Ouagadougou, Bobo-Dioulasso et Abidjan. Payez par Mobile Money, présentez le QR à l'entrée."
        canonicalUrl="https://tembas.com/"
        ogImage={TEMBA_OG_IMAGE}
      />

      <section className="relative -mt-14 min-w-0 bg-brand text-white lg:-mt-[72px]">
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <DomePattern variant="hero" className="hidden object-right-bottom md:block" />
          <DomePattern variant="hero-mobile" className="object-right-bottom md:hidden" />
        </div>
        <div className="relative grid min-w-0 items-center gap-5 px-5 pb-5 pt-16 md:gap-8 md:pb-8 md:pt-20 min-[1100px]:grid-cols-[minmax(0,680px)_440px] min-[1100px]:justify-between min-[1100px]:px-16 min-[1100px]:pb-14 min-[1100px]:pt-[104px] min-[1440px]:px-20">
          <div>
            <p className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-white/80 md:text-[13.5px]"><i className="h-1.5 w-1.5 rounded-full bg-[#F6B84A]" /> {tx("Billetterie officielle · Burkina Faso · Côte d’Ivoire")}</p>
            <h1 className="mt-2 max-w-[680px] font-display text-[30px] font-bold leading-[1.08] tracking-[-0.04em] text-white md:mt-4 md:text-[60px] md:leading-none">
              {tx("Les meilleures sorties, réservées en FCFA.")}
            </h1>
            <p className="mb-5 mt-3 hidden max-w-[560px] text-[15px] leading-relaxed text-white/85 md:mb-0 md:mt-4 md:block md:text-[18px] md:leading-[1.5]">
              {tx("Concerts, festivals et spectacles à Ouaga, Bobo et Abidjan. Payez par Mobile Money, présentez le QR à l’entrée.")}
            </p>
            <form onSubmit={onSearch} className="mt-4 md:hidden">
              <div className="flex h-11 items-center gap-2 rounded-[12px] bg-white px-3 text-ink shadow-[0_18px_40px_-22px_rgba(3,6,30,0.55)]">
                <button type="submit" aria-label={tx("Rechercher")} className="shrink-0 text-ink-3">
                  <MagnifyingGlass size={18} />
                </button>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={tx("Artiste, événement, lieu")}
                  className="min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-ink-4 focus:outline-none"
                />
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <label className="relative inline-flex h-8 max-w-full items-center rounded-full border border-white/30 bg-white/10 pl-3 pr-7 text-[13px] font-medium text-white">
                  <select
                    aria-label={tx("Ville")}
                    value={where}
                    onChange={(e) => pickWhere(e.target.value)}
                    className="absolute inset-0 cursor-pointer appearance-none opacity-0"
                  >
                    <option value="">{tx("Toutes les villes")}</option>
                    {cities.map((city) => (
                      <option key={city} value={city}>{tx(city)}</option>
                    ))}
                  </select>
                  <span className="truncate">{tx(where || 'Toutes les villes')}</span>
                  <CaretDown size={12} weight="bold" className="pointer-events-none absolute right-2" />
                </label>
                <label className="relative inline-flex h-8 max-w-full items-center rounded-full border border-white/30 bg-white/10 pl-3 pr-7 text-[13px] font-medium text-white">
                  <select
                    aria-label={tx("Date")}
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                    className="absolute inset-0 cursor-pointer appearance-none opacity-0"
                  >
                    <option value="">{tx("Toutes les dates")}</option>
                    <option value="today">{tx("Ce soir")}</option>
                    <option value="weekend">{tx("Ce week-end")}</option>
                    <option value="week">{tx("Cette semaine")}</option>
                  </select>
                  <span className="truncate">{whenLabel}</span>
                  <CaretDown size={12} weight="bold" className="pointer-events-none absolute right-2" />
                </label>
              </div>
            </form>
            <form onSubmit={onSearch} className="mt-5 hidden max-w-[680px] grid-cols-1 gap-2 rounded-[14px] bg-white p-2 text-ink shadow-[0_18px_40px_-22px_rgba(3,6,30,0.55)] md:grid md:grid-cols-[minmax(0,1.4fr)_1px_minmax(0,1.1fr)_1px_minmax(0,1.1fr)_auto] md:items-center md:gap-0">
              <label className="px-3 py-1.5">
                <span className="block text-[12px] font-semibold text-ink-3">{tx("Quoi")}</span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={tx("Artiste, événement, lieu")}
                  className="mt-0.5 w-full bg-transparent text-[15px] text-ink placeholder:text-ink-4 focus:outline-none"
                />
              </label>
              <span className="hidden h-9 bg-line md:block" />
              <label className="relative border-t border-line px-3 py-1.5 md:border-t-0">
                <span className="block text-[12px] font-semibold text-ink-3">{tx("Où")}</span>
                <select
                  value={where}
                  onChange={(e) => pickWhere(e.target.value)}
                  className="mt-0.5 w-full appearance-none bg-transparent pr-6 text-[15px] font-medium focus:outline-none"
                >
                  <option value="">{tx("Toutes les villes")}</option>
                  {cities.map((city) => (
                    <option key={city} value={city}>{tx(city)}</option>
                  ))}
                </select>
                <CaretDown size={16} className="pointer-events-none absolute bottom-3 right-3 text-ink-3" />
              </label>
              <span className="hidden h-9 bg-line md:block" />
              <label className="relative border-t border-line px-3 py-1.5 md:border-t-0">
                <span className="block text-[12px] font-semibold text-ink-3">{tx("Quand")}</span>
                <select
                  value={when}
                  onChange={(e) => setWhen(e.target.value)}
                  className="mt-0.5 w-full appearance-none bg-transparent pr-6 text-[15px] font-medium focus:outline-none"
                >
                  <option value="">{tx("Toutes les dates")}</option>
                  <option value="today">{tx("Ce soir")}</option>
                  <option value="weekend">{tx("Ce week-end")}</option>
                  <option value="week">{tx("Cette semaine")}</option>
                </select>
                <CaretDown size={16} className="pointer-events-none absolute bottom-3 right-3 text-ink-3" />
              </label>
              <button type="submit" className="inline-flex h-12 items-center justify-center gap-2 rounded-[10px] bg-brand px-5 text-[15px] font-semibold text-white md:h-[52px]">
                <MagnifyingGlass size={18} />
                {tx("Rechercher")}
              </button>
            </form>
            <div className="mt-5 hidden flex-nowrap gap-6 overflow-hidden text-[14px] font-medium text-white/80 md:flex">
              <span className="inline-flex items-center gap-2"><DeviceMobile size={18} /> {tx("Mobile Money ou carte")}</span>
              <span className="inline-flex items-center gap-2"><SealCheck size={18} /> {tx("Prix officiels, sans revente")}</span>
              <span className="inline-flex items-center gap-2"><QrCode size={18} /> {tx("Billet QR, même hors ligne")}</span>
            </div>
          </div>

          {featured.length > 0 && (
            <div className="min-w-0">
              <div
                ref={featuredScroller}
                onScroll={onFeaturedScroll}
                className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [touch-action:pan-x_pan-y] [&::-webkit-scrollbar]:hidden"
              >
                {featured.map((event) => (
                  <div key={event.id} className="w-full min-w-full shrink-0 snap-start">
                    <Link to={eventPublicPath(event)} className="grid grid-cols-1 overflow-hidden rounded-2xl bg-white text-ink md:grid-cols-[112px_minmax(0,1fr)] min-[1100px]:grid-cols-[200px_minmax(0,1fr)]">
                      <div className="relative h-[200px] min-w-0 overflow-hidden md:h-auto md:min-h-[140px] min-[1100px]:min-h-[250px]">
                        <FlyerFrame src={event.image_url} alt={event.title} eager className="absolute inset-0 h-full w-full rounded-none" />
                        <span className="absolute left-2 top-2 rounded-md bg-[#F6B84A] px-2 py-1 text-[12px] font-semibold text-ink">{tx("À la une")}</span>
                      </div>
                      <div className="flex min-w-0 flex-col px-3.5 py-2.5 md:p-3.5 min-[1100px]:p-5">
                        <div className="flex flex-wrap items-baseline gap-x-2 md:block">
                        <p className="text-[12px] font-semibold text-ink-3">{tx(featuredKind(event))}</p>
                        <p className="text-[13px] font-semibold text-brand md:mt-2">{event.is_permanent ? tx('Ouvert tous les jours') : `${formatCalendarDate(event.date, { weekday: 'short', day: 'numeric', month: 'short' }, event.timezone)}${formatEventTime(event.time) ? ` · ${formatEventTime(event.time)}` : ''}`}</p>
                        </div>
                        <p className="mt-1 font-display text-[17px] font-bold leading-tight min-[1100px]:text-[22px]">{event.title}</p>
                        <p className="mt-1 text-[12.5px] text-ink-3 min-[1100px]:text-[13.5px]">{shortPlace(event.location, event.city).label}</p>
                        <FeaturedHeroPrice event={event} />
                        <span className="mt-3 hidden h-[42px] items-center justify-center rounded-[10px] bg-brand text-[14.5px] font-semibold text-white min-[1100px]:inline-flex">{tx("Voir l’événement")} <ArrowRight size={16} /></span>
                      </div>
                    </Link>
                  </div>
                ))}
              </div>
              {featured.length > 1 && (
                <div className="mt-3 flex items-center gap-3 text-[13.5px] text-white/80">
                  <span className="flex gap-1.5">
                    {featured.map((event, index) => (
                      <button
                        key={event.id}
                        type="button"
                        aria-label={tx(`À la une ${index + 1}`)}
                        aria-current={index === slide ? 'true' : undefined}
                        onClick={() => goToSlide(index)}
                        className={`h-1 rounded-full ${index === slide ? 'w-8 bg-white' : 'w-4 bg-white/40'}`}
                      />
                    ))}
                  </span>
                  <span>{slide + 1} / {featured.length}</span>
                  <span className="hidden min-w-0 flex-1 truncate min-[1100px]:inline">{tx("· Suivant :")} {featured[(slide + 1) % featured.length].title}</span>
                  <button type="button" aria-label={tx("Précédent")} onClick={() => goToSlide(slide - 1)} className="hidden h-[34px] w-[34px] place-items-center rounded-full border border-white/30 min-[1100px]:grid"><CaretLeft size={15} weight="bold" /></button>
                  <button type="button" aria-label={tx("Suivant")} onClick={() => goToSlide(slide + 1)} className="hidden h-[34px] w-[34px] place-items-center rounded-full border border-white/30 min-[1100px]:grid"><CaretRight size={15} weight="bold" /></button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <div className="sticky top-14 z-40 border-b border-line bg-white lg:top-[72px]">
        <div className="flex h-[72px] min-w-0 items-center gap-2.5 overflow-x-auto overscroll-x-contain px-5 min-[1280px]:px-16 min-[1440px]:px-20 [scrollbar-width:none] [touch-action:pan-x_pan-y] [&::-webkit-scrollbar]:hidden">
          <label className="hidden h-[42px] shrink-0 items-center gap-1.5 rounded-[10px] border border-line px-3 text-[14.5px] font-semibold md:inline-flex">
            <select aria-label={tx("Ville")} value={filters.city} onChange={(event) => pickCity(event.target.value)} className="appearance-none bg-transparent pr-4 focus:outline-none">
              {cityOptions.map((city) => <option key={city}>{tx(city)}</option>)}
            </select>
            <CaretDown size={13} weight="bold" />
          </label>
          <span className="hidden h-7 w-px bg-line md:block" />
          <button type="button" onClick={() => setFilters({ ...filters, tonight: !filters.tonight, weekend: false })} className={`inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[14px] font-medium ${filters.tonight ? 'border-ink bg-ink text-white' : 'border-line'}`}><Moon size={17} /> {tx("Ce soir")}</button>
          <button type="button" onClick={() => setFilters({ ...filters, weekend: !filters.weekend, tonight: false })} className={`inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[14px] font-medium ${filters.weekend ? 'border-ink bg-ink text-white' : 'border-line'}`}><CalendarBlank size={17} /> {tx("Ce week-end")}</button>
          <span className="hidden h-7 w-px bg-line md:block" />
          {CHIP.filter((chip) => (categoryCounts[chip.kind] || 0) > 0).map((chip) => (
            <Link key={tx(chip.label)} to={chip.to} className="inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-line px-3.5 text-[14px] font-medium">
              <chip.icon size={17} /> {tx(chip.label)}
            </Link>
          ))}
          <Link to="/events" className="ml-auto inline-flex shrink-0 items-center gap-1 text-[14.5px] font-semibold text-brand"><CalendarDots size={16} /> {tx("Agenda complet")}</Link>
        </div>
      </div>
      <HomeRails events={dedupeEvents([...(filteredEvents ?? []), ...running])} permanent={permanent} ready={ready} loading={loading} spans={spans} kinds={kinds} filters={filters} />

      <section className="px-5 pt-12 min-[1280px]:px-16 min-[1440px]:px-20">
        <AppBand />
      </section>

      <section className="px-5 pb-20 pt-8 min-[1280px]:px-16 min-[1440px]:px-20">
        <div className="grid items-center gap-8 rounded-[20px] bg-[#F7F4EE] px-6 py-8 md:grid-cols-[1.1fr_1fr] md:px-14 md:py-12">
          <div>
            <p className="text-[13.5px] font-semibold text-brand">{tx("Organisateurs")}</p>
            <h2 className="mt-3 font-display text-[32px] font-bold leading-[1.05] tracking-[-0.03em] md:text-[40px]">{tx("Vous organisez")}<br />{tx("un événement ?")}</h2>
            <p className="mt-3 max-w-[460px] text-[16.5px] leading-relaxed text-ink-3">{tx("Vendez vos billets en FCFA, suivez vos ventes et contrôlez l’entrée avec Temba.")}</p>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row">
              <Link to="/organizers" className="inline-flex h-12 items-center justify-center gap-2 rounded-[10px] bg-brand px-5 text-[15px] font-semibold text-white">{tx("Devenir organisateur")} <ArrowRight size={16} /></Link>
              <a href="https://wa.me/22674750815" className="inline-flex h-12 items-center justify-center gap-2 rounded-[10px] border border-line bg-white px-5 text-[15px] font-semibold"><WhatsappLogo size={18} /> {tx("Parler à l’équipe")}</a>
            </div>
          </div>
          <div className="space-y-3.5 text-[15px] text-ink-2">
            <p className="flex gap-3"><Coins size={22} className="shrink-0 text-brand" /><span><b className="block text-ink">{tx("Vente en FCFA")}</b>{tx("Mobile Money et carte, au prix que vous fixez.")}</span></p>
            <p className="flex gap-3"><ChartLineUp size={22} className="shrink-0 text-brand" /><span><b className="block text-ink">{tx("Suivi des ventes")}</b>{tx("Billets vendus et recettes, événement par événement.")}</span></p>
            <p className="flex gap-3"><Scan size={22} className="shrink-0 text-brand" /><span><b className="block text-ink">{tx("Contrôle à l’entrée")}</b>{tx("Les billets QR sont vérifiés à la porte.")}</span></p>
          </div>
        </div>
      </section>
    </div>
  );
}
