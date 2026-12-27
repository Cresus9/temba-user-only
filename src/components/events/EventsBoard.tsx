import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarBlank, CalendarPlus, CaretLeft, CaretRight, Rows, SquaresFour, WhatsappLogo } from '@phosphor-icons/react';
import type { Event } from '../../types/event';
import { useEventSchedule } from '../../hooks/useEventSchedule';
import { eventPublicPath } from '../../utils/eventPath';
import { useCardPrice } from './EventCardPrice';
import PromoExtras from './PromoExtras';
import { calendarDayInZone, formatCalendarDate, formatCurrency, formatEventTime } from '../../utils/formatters';
import {
  cityKey,
  eventToday,
  eventTimeZone,
  cityName,
  dedupeEvents,
  groupAgenda,
  isPastSpan,
  listedPrice,
  overlaps,
  placeLabel,
  spanFor,
  thisWeekBounds,
  weekdayIndex,
  weekendBounds,
  whenLabel,
  ymd,
  type CategoryKind,
  type ScheduleSpan,
} from '../../utils/eventDisplay';
import DisplayCard from './DisplayCard';
import FlyerFrame, { CardSkeleton } from './FlyerFrame';
import QuickFilters, { HOME_CITIES, type QuickFilterState } from './QuickFilters';
import { useTranslation, useTx } from '../../context/TranslationContext';

function calendarHref(event: Event) {
  const start = ymd(event.date).replace(/-/g, '');
  if (start.length !== 8) return eventPublicPath(event);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${start}/${start}`,
    location: placeLabel(event),
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

function FeaturedHero({ events, spans }: { events: Event[]; spans: Map<string, ScheduleSpan> }) {
  const tx = useTx();
  const [index, setIndex] = useState(0);
  const featured = events.filter((event) => event.featured && !isPastSpan(spans.get(event.id) ?? spanFor(event)));
  const event = featured[index];
  const span = event ? spans.get(event.id) ?? spanFor(event) : undefined;
  // Hooks run before the early return.
  const price = useCardPrice(event ?? {});
  if (!event) return null;
  const share = `https://wa.me/?text=${encodeURIComponent(`${event.title} ${window.location.origin}${eventPublicPath(event)}`)}`;
  return (
    <section className="relative overflow-hidden bg-ink text-white">
      {event.image_url ? <img src={event.image_url} alt="" className="absolute -inset-[8%] h-[116%] w-[116%] object-cover blur-[40px] brightness-[.55]" /> : null}
      <div className="absolute inset-0 bg-gradient-to-r from-[rgba(3,6,30,0.92)] via-[rgba(3,6,30,0.72)] to-[rgba(3,6,30,0.25)]" />
      <div className="relative mx-auto flex max-w-[1440px] flex-col gap-6 px-5 py-8 md:flex-row md:items-center md:justify-between md:px-16 md:py-12 xl:px-20">
        <div className="max-w-[640px]">
          <p className="text-[13.5px] font-semibold text-white/75"><span className="mr-2 rounded-md bg-[#F6B84A] px-2 py-1 text-ink">{tx("À la une")}</span>{tx(whenLabel(event, span))}</p>
          <h1 className="mt-3 font-display text-[40px] font-bold leading-none tracking-[-0.04em] md:text-[64px]">{event.title}</h1>
          <p className="mt-4 text-[16px] text-white/85">{tx(placeLabel(event))}</p>
          <p className="mt-4 font-display text-[22px] font-bold">{tx(price.label)}</p>
          {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-1" /> : null}
          <div className="mt-6 flex flex-wrap gap-2">
            <Link to={eventPublicPath(event)} className="inline-flex h-[52px] items-center rounded-[10px] bg-white px-5 text-[16px] font-semibold text-ink">{tx("Voir l’événement")}</Link>
            <a href={share} className="inline-flex h-[52px] items-center gap-2 rounded-[10px] border border-white/25 px-4 text-white"><WhatsappLogo size={18} /> {tx("Partager")}</a>
            <a href={calendarHref(event)} className="inline-flex h-[52px] w-[52px] items-center justify-center rounded-[10px] border border-white/25" aria-label={tx("Ajouter au calendrier")}><CalendarPlus size={18} /></a>
          </div>
          {featured.length > 1 && (
            <div className="mt-8 flex items-center gap-3 text-[14px] text-white/70">
              <button type="button" aria-label={tx("Précédent")} onClick={() => setIndex((i) => (i - 1 + featured.length) % featured.length)}><CaretLeft /></button>
              <span>{index + 1} / {featured.length}</span>
              <span>{tx("Suivant :")} {featured[(index + 1) % featured.length].title}</span>
              <button type="button" aria-label={tx("Suivant")} onClick={() => setIndex((i) => (i + 1) % featured.length)}><CaretRight /></button>
            </div>
          )}
        </div>
        <div className="w-full max-w-[440px] overflow-hidden rounded-xl shadow-[0_30px_60px_-20px_rgba(0,0,0,.7)]">
          {event.image_url ? <img src={event.image_url} alt="" className="w-full object-contain" /> : <FlyerFrame src="" alt="" />}
        </div>
      </div>
    </section>
  );
}

function BoardRowPrice({ event }: { event: Event }) {
  const tx = useTx();
  const price = useCardPrice(event);
  return (
    <span className="text-right text-[15px] font-semibold">
      <span className="block">{tx(price.label)}</span>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-0.5 justify-end" /> : null}
    </span>
  );
}

function MonthCalendar({ month, activeDays, today }: { month: string; activeDays: Set<string>; today: string }) {
  const { locale } = useTranslation();
  const [y, m] = month.split('-').map(Number);
  const first = weekdayIndex(`${month}-01`);
  const mondayIndex = (first + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(mondayIndex).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  return (
    <div>
      <p className="mb-2 font-display text-[16px] font-bold capitalize">{formatCalendarDate(`${month}-01`, { month: 'long', year: 'numeric' })}</p>
      <div className="grid grid-cols-7 text-center text-[12px] text-ink-4">
        {(locale === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['L', 'M', 'M', 'J', 'V', 'S', 'D']).map((d, i) => <span key={`${d}${i}`} className="py-1">{d}</span>)}
        {cells.map((day, i) => {
          if (!day) return <span key={`e${i}`} />;
          const iso = `${month}-${String(day).padStart(2, '0')}`;
          const has = activeDays.has(iso);
          return (
            <span key={iso} className={`relative grid h-9 place-items-center text-[14px] ${iso === today ? 'rounded-lg shadow-[inset_0_0_0_1.5px_#03061E]' : ''} ${has ? 'font-semibold text-ink' : 'text-ink-3'}`}>
              {day}
              {has ? <i className="absolute bottom-1 h-1 w-1 rounded-full bg-brand" /> : null}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Filters a landing page starts with (instead of the URL's ?location=&date=&category=). */
export type EventsBoardPreset = { location?: string; date?: 'weekend'; category?: 'concerts' };

export default function EventsBoard({ events, loading, preset, hideHero = false }: { events: Event[]; loading: boolean; preset?: EventsBoardPreset; hideHero?: boolean }) {
  const tx = useTx();
  const [urlParams] = useSearchParams();
  const params = useMemo(() => {
    if (!preset) return urlParams;
    const next = new URLSearchParams(urlParams);
    if (preset.location) next.set('location', preset.location);
    if (preset.date) next.set('date', preset.date);
    if (preset.category) next.set('category', preset.category);
    return next;
  }, [urlParams, preset?.location, preset?.date, preset?.category]);
  const { spans, kinds, concertIds, running } = useEventSchedule(events);
  const catalog = useMemo(() => dedupeEvents([...events, ...running]), [events, running]);
  const today = calendarDayInZone();
  const nowMs = Date.now();
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [sheet, setSheet] = useState(false);
  const [filters, setFilters] = useState<QuickFilterState>({
    city: params.get('location') || 'Toutes les villes',
    tonight: params.get('date') === 'today',
    weekend: params.get('date') === 'weekend',
    free: false,
  });
  const [kind, setKind] = useState<'' | CategoryKind>(params.get('category') === 'concerts' ? 'concert' : '');
  const [band, setBand] = useState<'' | 'lt5' | 'mid' | 'gt10'>('');
  const [when, setWhen] = useState<'' | 'today' | 'weekend' | 'week' | 'month'>(params.get('date') === 'weekend' ? 'weekend' : '');
  const [draft, setDraft] = useState({ city: filters.city, kind, band, when });
  const query = (params.get('query') || '').toLowerCase();

  const matches = (event: Event, criteria: { city: string; kind: '' | CategoryKind; band: '' | 'lt5' | 'mid' | 'gt10'; when: '' | 'today' | 'weekend' | 'week' | 'month'; tonight: boolean; weekend: boolean }) => {
    const span = spans.get(event.id) ?? spanFor(event);
    if (!event.is_permanent && isPastSpan(span, new Date(nowMs))) return false;
    if (query && !`${event.title} ${event.location} ${event.city}`.toLowerCase().includes(query)) return false;
    if (criteria.city !== 'Toutes les villes' && cityName(cityKey(event)) !== criteria.city && (event.city || '') !== criteria.city) return false;
    // Date filters follow each event's own calendar day.
    const day = eventToday(event, today, new Date(nowMs));
    const local = eventTimeZone(event.timezone) !== 'Africa/Ouagadougou';
    const weekend = weekendBounds(local ? day : today);
    const week = thisWeekBounds(local ? day : today);
    const wantTonight = criteria.tonight || criteria.when === 'today';
    const wantWeekend = criteria.weekend || criteria.when === 'weekend';
    if (wantTonight && ymd(event.date) !== day && !span.dates.includes(day)) return false;
    if (wantWeekend && !overlaps(span, weekend.start, weekend.end)) return false;
    if (criteria.when === 'week' && !overlaps(span, week.start, week.end)) return false;
    if (criteria.when === 'month' && !ymd(event.date).startsWith(day.slice(0, 7))) return false;
    if (criteria.kind === 'attraction' && !event.is_permanent && kinds.get(event.id) !== 'attraction') return false;
    if (criteria.kind === 'concert' && !concertIds.has(event.id)) return false;
    if (criteria.kind && criteria.kind !== 'attraction' && criteria.kind !== 'concert' && kinds.get(event.id) !== criteria.kind) return false;
    const price = listedPrice(event);
    if (criteria.band === 'lt5' && !(price != null && price < 5000)) return false;
    if (criteria.band === 'mid' && !(price != null && price >= 5000 && price <= 10000)) return false;
    if (criteria.band === 'gt10' && !(price != null && price > 10000)) return false;
    return true;
  };

  const visible = useMemo(() => {
    return catalog.filter((event) => matches(event, { ...filters, kind, band, when }));
  }, [catalog, spans, filters, query, kinds, concertIds, today, nowMs, kind, band, when]);

  const groups = groupAgenda(visible, spans, today, new Date(nowMs));
  const activeDays = new Set(visible.flatMap((event) => (spans.get(event.id) ?? spanFor(event)).dates));
  const counts = HOME_CITIES.filter((city) => city !== 'Toutes les villes').map((city) => ({
    city,
    n: catalog.filter((event) => !isPastSpan(spans.get(event.id) ?? spanFor(event), new Date(nowMs)) && (cityName(cityKey(event)) === city || event.city === city)).length,
  }));
  const month = today.slice(0, 7);

  return (
    <div className="bg-white">
      {hideHero ? null : loading ? (
        <div className="flex gap-5 px-5 py-10 md:px-16">{Array.from({ length: 4 }).map((_, i) => <CardSkeleton key={i} />)}</div>
      ) : (
        <FeaturedHero events={catalog} spans={spans} />
      )}
      <QuickFilters value={filters} onChange={setFilters} />
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-5 py-4 md:px-16 xl:px-20">
        <p className="text-[14px] text-ink-3">{tx(`${visible.length} événement${visible.length > 1 ? 's' : ''}`)}</p>
        <div className="flex rounded-[10px] bg-surf p-1">
          <button type="button" onClick={() => setView('list')} className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13.5px] font-semibold ${view === 'list' ? 'bg-white text-ink shadow-sm' : 'text-ink-3'}`}><Rows size={16} /> {tx("Liste")}</button>
          <button type="button" onClick={() => setView('grid')} className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13.5px] font-semibold ${view === 'grid' ? 'bg-white text-ink shadow-sm' : 'text-ink-3'}`}><SquaresFour size={16} /> {tx("Grille")}</button>
        </div>
        <button type="button" className="h-9 rounded-full border border-line px-3 text-[13.5px] font-semibold md:hidden" onClick={() => { setDraft({ city: filters.city, kind, band, when: filters.tonight ? 'today' : filters.weekend ? 'weekend' : when }); setSheet(true); }}>{tx("Filtres")}</button>
      </div>
      <div className="mx-auto flex max-w-[1440px] items-start gap-10 px-5 pb-16 md:px-16 xl:px-20">
        <div className="min-w-0 flex-1">
          {groups.length === 0 && !loading ? <p className="text-[15px] text-ink-2">{tx("Aucun événement ne correspond à ces filtres.")}</p> : null}
          {view === 'grid' ? (
            <div className="grid min-w-0 grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
              {visible.map((event) => <DisplayCard key={event.id} event={event} span={spans.get(event.id)} variant="grid" />)}
            </div>
          ) : groups.map((group) => (
            <section key={group.id}>
              <h2 className="mt-8 font-display text-[28px] font-bold tracking-[-0.03em]">{tx(group.title)}</h2>
              {group.days.map((day) => (
                <div key={day.date || day.label}>
                  {day.label ? <p className="pb-2 pt-4 font-display text-[18px] font-bold">{day.label}</p> : null}
                  {day.events.map((event) => (
                      <Link key={event.id} to={eventPublicPath(event)} className="grid grid-cols-[64px_72px_minmax(0,1fr)_auto] items-center gap-4 border-t border-line py-3">
                        <span className="text-[14px] font-semibold tabular-nums">{formatEventTime(event.time) || '—'}</span>
                        <FlyerFrame src={event.image_url} alt="" className="w-full min-w-0" sizes="72px" />
                        <span className="min-w-0">
                          <span className="block truncate font-display text-[17px] font-bold">{event.title}</span>
                          <span className="mt-0.5 block truncate text-[14px] text-ink-3">{tx(placeLabel(event))}</span>
                        </span>
                        <BoardRowPrice event={event} />
                      </Link>
                  ))}
                </div>
              ))}
            </section>
          ))}
        </div>
        <aside className="sticky top-24 hidden w-[300px] shrink-0 space-y-4 lg:block">
          <div className="rounded-2xl border border-line p-4">
            <MonthCalendar month={month} activeDays={activeDays} today={today} />
            <p className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-3"><i className="h-1.5 w-1.5 rounded-full bg-brand" /> {tx("Jours avec au moins un événement")}</p>
          </div>
          <div className="rounded-2xl border border-line p-4">
            <p className="font-display text-[16px] font-bold">{tx("Par ville")}</p>
            {counts.map((row) => (
              <button key={row.city} type="button" onClick={() => setFilters({ ...filters, city: row.city })} className="flex w-full justify-between border-t border-line py-2.5 text-left text-[15px]">
                <span>{row.city}</span><span className="text-ink-3">{row.n}</span>
              </button>
            ))}
          </div>
        </aside>
      </div>
      {sheet && (
        <FilterSheet
          events={dedupeEvents(events)}
          draft={draft}
          onDraft={setDraft}
          onClose={() => setSheet(false)}
          onApply={() => {
            setFilters({ ...filters, city: draft.city, tonight: draft.when === 'today', weekend: draft.when === 'weekend' });
            setKind(draft.kind);
            setBand(draft.band);
            setWhen(draft.when);
            setSheet(false);
          }}
          onClear={() => setDraft({ city: 'Toutes les villes', kind: '', band: '', when: '' })}
          countOf={(next) => dedupeEvents(events).filter((event) => matches(event, { ...filters, ...next, tonight: next.when === 'today', weekend: next.when === 'weekend' })).length}
        />
      )}
      <p className="sr-only"><CalendarBlank /> {tx("Agenda")}</p>
    </div>
  );
}

type Draft = { city: string; kind: '' | CategoryKind; band: '' | 'lt5' | 'mid' | 'gt10'; when: '' | 'today' | 'weekend' | 'week' | 'month' };

function Chip({ on, children, onClick }: { on: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`h-9 shrink-0 rounded-full border px-3 text-[14px] font-medium ${on ? 'border-ink bg-ink text-white' : 'border-line bg-white'}`}>
      {children}
    </button>
  );
}

function FilterSheet({
  draft,
  onDraft,
  onClose,
  onApply,
  onClear,
  countOf,
}: {
  events: Event[];
  draft: Draft;
  onDraft: (next: Draft) => void;
  onClose: () => void;
  onApply: () => void;
  onClear: () => void;
  countOf: (next: Draft) => number;
}) {
  const tx = useTx();
  const count = countOf(draft);
  const cities = ['Toutes les villes', ...HOME_CITIES.filter((city) => city !== 'Toutes les villes')];
  const section = (title: string, body: ReactNode) => (
    <div className="border-t border-line py-4">
      <p className="mb-3 font-display text-[16px] font-bold">{title}</p>
      <div className="flex flex-wrap gap-2">{body}</div>
    </div>
  );
  return (
    <div className="fixed inset-0 z-[100] bg-[rgba(3,6,30,0.5)]" onClick={onClose}>
      <div className="absolute inset-x-0 bottom-0 top-16 flex flex-col rounded-t-2xl bg-white" onClick={(event) => event.stopPropagation()}>
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-[#D5D6E0]" />
        <div className="flex items-center justify-between px-5 py-3">
          <p className="font-display text-[20px] font-bold">{tx("Filtres")}</p>
          <button type="button" className="text-[14px] font-semibold text-brand" onClick={onClear}>{tx("Tout effacer")}</button>
        </div>
        <div className="flex-1 overflow-y-auto px-5">
          {section(tx('Ville'), cities.map((city) => (
            <Chip key={city} on={draft.city === city} onClick={() => onDraft({ ...draft, city })}>{tx(city)}</Chip>
          )))}
          {section(tx('Quand'), [
            ['', 'Toutes les dates'],
            ['today', 'Aujourd’hui'],
            ['weekend', 'Ce week-end'],
            ['week', 'Cette semaine'],
            ['month', 'Ce mois-ci'],
          ].map(([id, label]) => (
            <Chip key={label} on={draft.when === id} onClick={() => onDraft({ ...draft, when: id as Draft['when'] })}>{tx(label)}</Chip>
          )))}
          {section(tx('Catégorie'), [
            ['', 'Toutes'],
            ['concert', 'Concerts'],
            ['festival', 'Festivals'],
            ['cinema', 'Cinéma'],
            ['attraction', 'Attractions'],
          ].map(([id, label]) => (
            <Chip key={label} on={draft.kind === id} onClick={() => onDraft({ ...draft, kind: id as Draft['kind'] })}>{tx(label)}</Chip>
          )))}
          {section(tx('Prix'), [
            ['', 'Tous les prix'],
            ['lt5', `Moins de ${formatCurrency(5000)}`],
            ['mid', `${formatCurrency(5000)} – ${formatCurrency(10000)}`],
            ['gt10', `Plus de ${formatCurrency(10000)}`],
          ].map(([id, label]) => (
            <Chip key={label} on={draft.band === id} onClick={() => onDraft({ ...draft, band: id as Draft['band'] })}>{tx(label)}</Chip>
          )))}
        </div>
        <div className="border-t border-line px-5 py-4">
          <button type="button" className="h-[52px] w-full rounded-[10px] bg-brand text-[16px] font-semibold text-white" onClick={onApply}>
            {tx(`Afficher ${count} événement${count > 1 ? 's' : ''}`)}
          </button>
        </div>
      </div>
    </div>
  );
}
