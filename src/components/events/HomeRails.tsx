import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Event } from '../../types/event';
import DisplayCard from './DisplayCard';
import EventRail from './EventRail';
import { CardSkeleton } from './FlyerFrame';
import type { QuickFilterState } from './QuickFilters';
import ArtistsHighlight from '../home/ArtistsHighlight';
import { SHOW_FREE_FROM_ZERO_PRICE } from '../../utils/labels';
import { calendarDayInZone, formatCalendarDate } from '../../utils/formatters';
import {
  cityKey,
  cityName,
  eventTimeZone,
  eventToday,
  dedupeEvents,
  isPastSpan,
  overlaps,
  spanFor,
  weekendBounds,
  ymd,
  type CategoryKind,
  type ScheduleSpan,
} from '../../utils/eventDisplay';
import {
  isSaleSoon,
  newestFirst,
  nextSevenDays,
  runsOnDay,
  secondConcertCity,
} from '../../utils/homeFeed';
import { useTx } from '../../context/TranslationContext';
import { getActiveLocale } from '../../i18n/locale';

function matchesCity(event: Event, city: string) {
  if (!city || city === 'Toutes les villes') return true;
  return cityName(cityKey(event)) === city || (event.city || '').toLowerCase() === city.toLowerCase();
}

function matchesTime(event: Event, span: ScheduleSpan, filters: QuickFilterState, today: string, now: Date) {
  // "Ce soir" / "Ce week-end" follow the event's own calendar (Ouagadougou unless the event says otherwise).
  const day = eventToday(event, today, now);
  if (filters.tonight) return span.dates.includes(day) || ymd(event.date) === day;
  if (filters.weekend) {
    const weekend = weekendBounds(day);
    return overlaps(span, weekend.start, weekend.end);
  }
  return true;
}

export default function HomeRails({
  events,
  permanent = [],
  ready = true,
  loading,
  spans,
  kinds,
  filters,
}: {
  events: Event[];
  permanent?: Event[];
  ready?: boolean;
  loading: boolean;
  spans: Map<string, ScheduleSpan>;
  kinds: Map<string, CategoryKind>;
  filters: QuickFilterState;
}) {
  const tx = useTx();
  const ouagaToday = calendarDayInZone();
  const now = new Date();
  // The day strip follows the selected city's calendar: New York when the visitor picked New York.
  const today = filters.city === 'New York' ? calendarDayInZone('America/New_York', now) : ouagaToday;
  const weekend = weekendBounds(today);
  const days = nextSevenDays(today);
  const [selectedDay, setSelectedDay] = useState(today);
  useEffect(() => {
    setSelectedDay((current) => (days.some((day) => day.key === current) ? current : today));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);
  const upcoming = dedupeEvents(events).filter((event) => {
    const span = spans.get(event.id) ?? spanFor(event);
    if (event.is_permanent) return true;
    return !isPastSpan(span, now);
  });

  const spanOf = (event: Event) => spans.get(event.id) ?? spanFor(event);
  const inView = (event: Event) => {
    if (filters.free && SHOW_FREE_FROM_ZERO_PRICE && event.price !== 0) return false;
    return matchesTime(event, spanOf(event), filters, today, now);
  };

  const cityEvents = upcoming.filter((event) => matchesCity(event, filters.city) && inView(event) && !event.is_permanent);
  const weekendEvents = cityEvents.filter((event) => {
    const bounds = eventTimeZone(event.timezone) === 'Africa/Ouagadougou' ? weekend : weekendBounds(eventToday(event, today, now));
    return overlaps(spanOf(event), bounds.start, bounds.end);
  });
  const used = new Set(weekendEvents.map((event) => event.id));
  const concerts = cityEvents.filter((event) => kinds.get(event.id) === 'concert' && !used.has(event.id));
  concerts.forEach((event) => used.add(event.id));
  const festivals = cityEvents.filter((event) => kinds.get(event.id) === 'festival' && !used.has(event.id)).slice(0, 3);
  const attractions = dedupeEvents(permanent).filter((event) => event.is_permanent || event.attraction_type);

  const elsewhere = (['bobo', 'abidjan', 'ouaga'] as const)
    .map((key) => ({
      key,
      name: cityName(key),
      events: upcoming.filter((event) => !event.is_permanent && cityKey(event) === key && inView(event)),
    }))
    .filter((panel) => panel.name !== filters.city && panel.events.length > 0)
    .slice(0, 2);

  const weekendLabel = filters.city === 'Toutes les villes' ? 'Ce week-end' : `Ce week-end à ${filters.city}`;
  const emptyTime = filters.tonight ? 'ce soir' : 'ce week-end';

  const weekPool = upcoming.filter((event) => matchesCity(event, filters.city) && !event.is_permanent);
  const weekHasAny = weekPool.some((event) => days.some((day) => runsOnDay(event, spanOf(event), day.key)));
  const dayEvents = weekPool.filter((event) => runsOnDay(event, spanOf(event), selectedDay));
  const dayCounts: Record<string, number> = {};
  days.forEach((day) => {
    dayCounts[day.key] = weekPool.filter((event) => runsOnDay(event, spanOf(event), day.key)).length;
  });
  const cinema = cityEvents.filter((event) => kinds.get(event.id) === 'cinema').slice(0, 8);
  const sports = cityEvents.filter((event) => kinds.get(event.id) === 'sport').slice(0, 8);
  const soonSale = cityEvents.filter((event) => isSaleSoon(event)).slice(0, 8);
  const fresh = newestFirst(cityEvents, 8);
  const otherCity = secondConcertCity(filters.city);
  const otherConcerts = otherCity
    ? upcoming.filter((event) => !event.is_permanent && cityKey(event) === otherCity.key && kinds.get(event.id) === 'concert' && inView(event))
    : [];

  if (loading) {
    return (
      <div className="flex gap-5 overflow-hidden px-5 pt-10 md:px-16 xl:px-20">
        {Array.from({ length: 5 }).map((_, index) => <CardSkeleton key={index} width={236} />)}
      </div>
    );
  }

  return (
    <>
      {weekHasAny && (
        <section className="px-5 pt-10 md:pt-12 min-[1280px]:px-16 min-[1440px]:px-20">
          {/* Stays pinned just under the sticky navbar + quick filters (56px + 73px), so the heading is never sliced in half. */}
          <div className="sticky top-[129px] z-30 -mx-5 bg-white px-5 pb-4 pt-1 lg:top-[145px] min-[1280px]:-mx-16 min-[1280px]:px-16 min-[1440px]:-mx-20 min-[1440px]:px-20">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="font-display text-[18px] font-bold tracking-[-0.02em] md:text-[26px] md:tracking-[-0.025em]">{tx("Cette semaine")}</h2>
              <Link to="/events?date=week" className="text-[13.5px] font-semibold text-brand md:text-[14.5px]">{tx("Agenda")}</Link>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {days.map((day) => {
                const on = selectedDay === day.key;
                return (
                  <button
                    key={day.key}
                    type="button"
                    onClick={() => setSelectedDay(day.key)}
                    className={`flex h-[72px] w-[64px] shrink-0 flex-col items-center justify-center rounded-[10px] border text-center ${
                      on ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink'
                    }`}
                  >
                    <span className={`text-[11px] font-semibold uppercase tracking-wide ${on ? 'text-white/80' : 'text-ink-3'}`}>{tx(day.label)}</span>
                    <span className="mt-0.5 font-display text-[20px] font-bold leading-none tabular-nums">{day.date}</span>
                    <span className={`mt-1 text-[10px] ${on ? 'text-white/80' : 'text-ink-3'}`}>{getActiveLocale() === 'en' ? (dayCounts[day.key] || 0) : `${dayCounts[day.key] || 0} ${tx("év.")}`}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {dayEvents.length === 0 ? (
            <p className="mt-4 text-[15px] text-ink-2">{tx("Rien de programmé ce jour-là.")}</p>
          ) : (
            <div className="mt-4 flex gap-5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {dayEvents.slice(0, 8).map((event, index) => (
                <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 3} />
              ))}
            </div>
          )}
        </section>
      )}

      <EventRail
        title={weekendLabel}
        subtitle={tx(`${formatCalendarDate(weekend.start, { weekday: 'short', day: 'numeric', month: 'short' })} ${tx('et')} ${formatCalendarDate(weekend.end, { weekday: 'short', day: 'numeric', month: 'short' })} · ${tx(`${weekendEvents.length} événement${weekendEvents.length > 1 ? 's' : ''}`)}`)}
        href="/events?date=weekend"
        linkLabel={tx("Tout le week-end")}
        count={weekendEvents.length}
        empty={<p className="text-[15px] text-ink-2">{tx(`Rien ${emptyTime} à ${filters.city === 'Toutes les villes' ? 'l’affiche' : filters.city}.`)}</p>}
      >
        {weekendEvents.map((event, index) => (
          <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 4} />
        ))}
      </EventRail>

      <EventRail
        title={tx("Concerts à venir")}
        subtitle={concerts.length ? tx(`${concerts.length} concert${concerts.length > 1 ? 's' : ''}`) : tx('Les prochains concerts')}
        href="/events?category=concerts"
        count={ready ? concerts.length : 0}
        empty={ready ? <p className="text-[15px] text-ink-2">{tx(`Aucun concert à venir${filters.city === 'Toutes les villes' ? '' : ` à ${filters.city}`}.`)}</p> : <p className="text-[15px] text-ink-2">{tx("Chargement des concerts…")}</p>}
      >
        {concerts.map((event, index) => (
          <DisplayCard key={event.id} event={event} span={spanOf(event)} width={236} eager={index < 4} />
        ))}
      </EventRail>

      {otherCity && otherConcerts.length > 0 && (
        <EventRail
          title={`Concerts à ${otherCity.name}`}
          subtitle={tx(`${otherConcerts.length} concert${otherConcerts.length > 1 ? 's' : ''}`)}
          href={`/events?category=concerts&location=${encodeURIComponent(otherCity.name)}`}
          count={otherConcerts.length}
        >
          {otherConcerts.slice(0, 8).map((event, index) => (
            <DisplayCard key={event.id} event={event} span={spanOf(event)} width={236} eager={index < 4} />
          ))}
        </EventRail>
      )}

      {SHOW_FREE_FROM_ZERO_PRICE && (
        <EventRail title={tx("Entrée libre")} subtitle={tx("Sans billet payant")} href="/events?free=1" count={0}>
          {null}
        </EventRail>
      )}

      <section className="grid min-w-0 items-start gap-8 px-5 pt-12 min-[1100px]:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)] min-[1100px]:gap-12 min-[1280px]:px-16 min-[1440px]:px-20">
        <div className="min-w-0">
          <div className="mb-4 flex items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-[22px] font-bold tracking-[-0.025em] md:text-[26px]">{tx("Festivals et soirées")}</h2>
              <p className="mt-1 text-[14.5px] text-ink-3">{tx(`Aussi à ${filters.city === 'Toutes les villes' ? 'l’affiche' : filters.city}`)}</p>
            </div>
            <Link to="/events?category=festivals" className="text-[14.5px] font-semibold text-brand">{tx("Tout voir")}</Link>
          </div>
          {festivals.length === 0 ? (
            <p className="text-[15px] text-ink-2">{tx("Aucun festival à montrer pour ces filtres.")}</p>
          ) : (
            <div className="grid min-w-0 grid-cols-2 gap-4 min-[1100px]:grid-cols-3">
              {festivals.map((event) => <DisplayCard key={event.id} event={event} span={spanOf(event)} variant="grid" />)}
            </div>
          )}
        </div>
        <div className="min-w-0">
          <h2 className="font-display text-[22px] font-bold tracking-[-0.025em] md:text-[26px]">{tx("Ailleurs")}</h2>
          <p className="mt-1 text-[14.5px] text-ink-3">{tx("Le même agenda, dans les autres villes.")}</p>
          <div className="mt-4 grid gap-4">
            {elsewhere.map((panel) => (
              <div key={panel.key} className="min-w-0 max-w-full rounded-2xl border border-line bg-white px-5 pb-2 pt-5">
                <div className="mb-2 flex min-w-0 items-end justify-between gap-3">
                  <div>
                    <p className="font-display text-[22px] font-bold">{panel.name}</p>
                    <p className="text-[13.5px] text-ink-3">{tx(`${panel.events.length} événement${panel.events.length > 1 ? 's' : ''} à venir`)}</p>
                  </div>
                  <Link to={`/events?location=${encodeURIComponent(panel.name)}`} className="text-[14.5px] font-semibold text-brand">{tx("Voir")}</Link>
                </div>
                {panel.events.slice(0, 2).map((event) => (
                  <DisplayCard key={event.id} event={event} span={spanOf(event)} variant="compact" />
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>

      {cinema.length > 0 && (
        <EventRail
          title={tx("Cinéma")}
          subtitle={tx(`${cinema.length} séance${cinema.length > 1 ? 's' : ''} à venir`)}
          href="/events?category=cinema"
          count={cinema.length}
        >
          {cinema.map((event, index) => (
            <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 4} />
          ))}
        </EventRail>
      )}

      {sports.length > 0 && (
        <EventRail
          title={tx("Sport")}
          subtitle={tx(`${sports.length} événement${sports.length > 1 ? 's' : ''} à venir`)}
          href="/categories/sport"
          count={sports.length}
        >
          {sports.map((event, index) => (
            <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 4} />
          ))}
        </EventRail>
      )}

      {soonSale.length > 0 && (
        <EventRail
          title={tx("Bientôt en vente")}
          subtitle={tx("La vente n’est pas encore ouverte. Le prix affiché n’est pas une entrée libre.")}
          href="/events"
          count={soonSale.length}
        >
          {soonSale.map((event, index) => (
            <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 4} />
          ))}
        </EventRail>
      )}

      {fresh.length > 0 && (
        <EventRail title={tx("Nouveautés")} href="/events" count={fresh.length}>
          {fresh.map((event, index) => (
            <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < 4} />
          ))}
        </EventRail>
      )}

      <div className="px-5 pt-12 min-[1280px]:px-16 min-[1440px]:px-20 empty:hidden">
        <ArtistsHighlight />
      </div>

      {attractions.length > 0 && (
        <section className="px-5 pt-12 min-[1280px]:px-16 min-[1440px]:px-20">
          <div className="mb-4 flex min-w-0 items-end justify-between gap-4">
            <div className="min-w-0">
              <h2 className="font-display text-[22px] font-bold tracking-[-0.025em] md:text-[26px]">{tx("Ouvert toute l’année")}</h2>
              <p className="mt-1 text-[14.5px] text-ink-3">{tx("Parcs et zoos à visiter le jour de votre choix.")}</p>
            </div>
            <Link to="/attractions" className="text-[14.5px] font-semibold text-brand">{tx("Toutes les attractions")}</Link>
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            {attractions.slice(0, 2).map((event) => (
              <DisplayCard key={event.id} event={event} span={spanOf(event)} variant="attraction" />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
