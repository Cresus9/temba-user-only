import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Event } from '../../types/event';
import EventRail from './EventRail';
import DisplayCard from './DisplayCard';
import { CardSkeleton } from './FlyerFrame';
import type { QuickFilterState } from './QuickFilters';
import ArtistsHighlight from '../home/ArtistsHighlight';
import { SHOW_FREE_FROM_ZERO_PRICE } from '../../utils/labels';
import { calendarDayInZone, formatCalendarDate } from '../../utils/formatters';
import {
  cityKey,
  cityName,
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
  onlyFeaturedEvents,
  runsOnDay,
  secondConcertCity,
} from '../../utils/homeFeed';

function matchesCity(event: Event, city: string) {
  if (!city || city === 'Toutes les villes') return true;
  return cityName(cityKey(event)) === city || (event.city || '').toLowerCase() === city.toLowerCase();
}

function matchesTime(event: Event, span: ScheduleSpan, filters: QuickFilterState, today: string) {
  if (filters.tonight) return span.dates.includes(today) || ymd(event.date) === today;
  if (filters.weekend) {
    const weekend = weekendBounds(today);
    return overlaps(span, weekend.start, weekend.end);
  }
  return true;
}

const PAD = 'px-5 min-[1280px]:px-16 min-[1440px]:px-20';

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
  const today = calendarDayInZone();
  const weekend = weekendBounds(today);
  const days = nextSevenDays(today);
  const [selectedDay, setSelectedDay] = useState(today);

  const upcoming = dedupeEvents(events).filter((event) => {
    const span = spans.get(event.id) ?? spanFor(event);
    if (event.is_permanent) return true;
    return !isPastSpan(span, today);
  });

  const spanOf = (event: Event) => spans.get(event.id) ?? spanFor(event);
  const inView = (event: Event) => {
    if (filters.free && SHOW_FREE_FROM_ZERO_PRICE && event.price !== 0) return false;
    return matchesTime(event, spanOf(event), filters, today);
  };

  const cityEvents = upcoming.filter((event) => matchesCity(event, filters.city) && inView(event) && !event.is_permanent);

  const featured = onlyFeaturedEvents(cityEvents, spans, today).slice(0, 8);
  const weekPool = upcoming.filter((event) => matchesCity(event, filters.city) && !event.is_permanent);
  const weekHasAny = weekPool.some((event) => days.some((day) => runsOnDay(event, spanOf(event), day.key)));
  const dayEvents = weekPool.filter((event) => runsOnDay(event, spanOf(event), selectedDay));
  const dayCounts: Record<string, number> = {};
  days.forEach((day) => {
    dayCounts[day.key] = weekPool.filter((event) => runsOnDay(event, spanOf(event), day.key)).length;
  });

  const weekendEvents = cityEvents.filter((event) => overlaps(spanOf(event), weekend.start, weekend.end));
  // Concerts keep weekend dates — they are not removed from this rail.
  const concerts = cityEvents.filter((event) => kinds.get(event.id) === 'concert');
  const festivals = cityEvents.filter((event) => kinds.get(event.id) === 'festival').slice(0, 8);
  const cinema = cityEvents.filter((event) => kinds.get(event.id) === 'cinema');
  const sports = cityEvents.filter((event) => kinds.get(event.id) === 'sport');
  const soonSale = cityEvents.filter((event) => isSaleSoon(event)).slice(0, 8);
  const fresh = newestFirst(cityEvents, 8);
  const attractions = dedupeEvents(permanent).filter((event) => event.is_permanent || event.attraction_type);

  const otherCity = secondConcertCity(filters.city);
  const otherConcerts = otherCity
    ? upcoming.filter((event) => !event.is_permanent && cityKey(event) === otherCity.key && kinds.get(event.id) === 'concert' && inView(event))
    : [];

  const elsewhere = (['bobo', 'abidjan', 'ouaga'] as const)
    .map((key) => ({
      key,
      name: cityName(key),
      events: upcoming.filter((event) => !event.is_permanent && cityKey(event) === key && inView(event)),
    }))
    .filter((panel) => panel.name !== filters.city && panel.events.length > 0)
    .slice(0, 2);

  const weekendLabel = filters.city === 'Toutes les villes' ? 'Ce week-end' : `Ce week-end à ${filters.city}`;
  const cards = (list: Event[], eagerCount = 4, variant: 'rail' | 'compact' | 'grid' | 'attraction' = 'rail') =>
    list.map((event, index) => (
      <DisplayCard key={event.id} event={event} span={spanOf(event)} eager={index < eagerCount} variant={variant} />
    ));

  if (loading) {
    return (
      <div className={`flex gap-5 overflow-hidden pt-10 ${PAD}`}>
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="w-[180px] shrink-0 md:w-[200px]">
            <CardSkeleton />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      {featured.length > 0 && (
        <EventRail
          title="À la une"
          subtitle={featured.length === 1 ? '1 événement mis en avant' : `${featured.length} événements mis en avant`}
          href="/events"
          count={featured.length}
        >
          {cards(featured)}
        </EventRail>
      )}

      {weekHasAny && (
        <section className={`pt-10 md:pt-12 ${PAD}`}>
          <div className="mb-4 flex items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-[20px] font-bold tracking-[-0.025em] md:text-[26px]">Cette semaine</h2>
              <p className="mt-1 text-[13px] text-ink-3 md:text-[14.5px]">Les dates des sept prochains jours, jour par jour.</p>
            </div>
            <Link to="/events?date=week" className="text-[13.5px] font-semibold text-brand md:text-[14.5px]">Agenda</Link>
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
                  <span className={`text-[11px] font-semibold uppercase tracking-wide ${on ? 'text-white/80' : 'text-ink-3'}`}>{day.label}</span>
                  <span className="mt-0.5 font-display text-[20px] font-bold leading-none tabular-nums">{day.date}</span>
                  <span className={`mt-1 text-[10px] ${on ? 'text-white/80' : 'text-ink-3'}`}>{dayCounts[day.key] || 0} év.</span>
                </button>
              );
            })}
          </div>
          {dayEvents.length === 0 ? (
            <p className="mt-4 text-[15px] text-ink-3">Rien de programmé ce jour-là.</p>
          ) : (
            <div className="mt-4 flex gap-5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {cards(dayEvents.slice(0, 8), 3)}
            </div>
          )}
        </section>
      )}

      {weekendEvents.length > 0 && (
        <EventRail
          title={weekendLabel}
          subtitle={`${formatCalendarDate(weekend.start, { weekday: 'short', day: 'numeric', month: 'short' })} et ${formatCalendarDate(weekend.end, { weekday: 'short', day: 'numeric', month: 'short' })} · ${weekendEvents.length} événement${weekendEvents.length > 1 ? 's' : ''}`}
          href="/events?date=weekend"
          linkLabel="Tout le week-end"
          count={weekendEvents.length}
        >
          {cards(weekendEvents)}
        </EventRail>
      )}

      {festivals.length > 0 && (
        <EventRail
          title="Festivals"
          subtitle={`${festivals.length} festival${festivals.length > 1 ? 's' : ''} à venir`}
          href="/events?category=festivals"
          count={festivals.length}
        >
          {cards(festivals)}
        </EventRail>
      )}

      {concerts.length > 0 && (
        <EventRail
          title="Concerts"
          subtitle={`${concerts.length} concert${concerts.length > 1 ? 's' : ''} à venir`}
          href="/events?category=concerts"
          count={ready ? concerts.length : 0}
        >
          {cards(concerts.slice(0, 8))}
        </EventRail>
      )}

      {otherCity && otherConcerts.length > 0 && (
        <EventRail
          title={`Concerts à ${otherCity.name}`}
          subtitle={`${otherConcerts.length} concert${otherConcerts.length > 1 ? 's' : ''}`}
          href={`/events?category=concerts&location=${encodeURIComponent(otherCity.name)}`}
          count={otherConcerts.length}
        >
          {cards(otherConcerts.slice(0, 8))}
        </EventRail>
      )}

      {cinema.length > 0 && (
        <EventRail
          title="Cinéma"
          subtitle={`${cinema.length} séance${cinema.length > 1 ? 's' : ''} à venir`}
          href="/events?category=cinema"
          count={cinema.length}
        >
          {cards(cinema.slice(0, 8))}
        </EventRail>
      )}

      {sports.length > 0 && (
        <EventRail
          title="Sport"
          subtitle={`${sports.length} événement${sports.length > 1 ? 's' : ''} à venir`}
          href="/categories/sport"
          count={sports.length}
        >
          {cards(sports.slice(0, 8))}
        </EventRail>
      )}

      {soonSale.length > 0 && (
        <EventRail
          title="Bientôt en vente"
          subtitle="La vente n’est pas encore ouverte. Le prix affiché n’est pas une entrée libre."
          href="/events"
          count={soonSale.length}
        >
          {cards(soonSale)}
        </EventRail>
      )}

      {fresh.length > 0 && (
        <EventRail title="Nouveautés" href="/events" count={fresh.length}>
          {cards(fresh)}
        </EventRail>
      )}

      <div className={`pt-10 md:pt-12 ${PAD}`}>
        <ArtistsHighlight />
      </div>

      {elsewhere.length > 0 && (
        <section className={`pt-10 md:pt-12 ${PAD}`}>
          <h2 className="font-display text-[20px] font-bold tracking-[-0.025em] md:text-[26px]">Ailleurs</h2>
          <p className="mt-1 text-[13px] text-ink-3 md:text-[14.5px]">Le même agenda, dans les autres villes.</p>
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {elsewhere.map((panel) => (
              <div key={panel.key} className="min-w-0 max-w-full rounded-2xl border border-line bg-white px-5 pb-2 pt-5">
                <div className="mb-2 flex min-w-0 items-end justify-between gap-3">
                  <div>
                    <p className="font-display text-[22px] font-bold tracking-[-0.03em]">{panel.name}</p>
                    <p className="text-[13px] text-ink-3">{panel.events.length} événement{panel.events.length > 1 ? 's' : ''} à venir</p>
                  </div>
                  <Link to={`/events?location=${encodeURIComponent(panel.name)}`} className="text-[13.5px] font-semibold text-brand">Voir</Link>
                </div>
                {panel.events.slice(0, 2).map((event) => (
                  <DisplayCard key={event.id} event={event} span={spanOf(event)} variant="compact" />
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {attractions.length > 0 && (
        <EventRail
          title="Ouvert toute l’année"
          subtitle="Parcs et zoos à visiter le jour de votre choix."
          href="/attractions"
          linkLabel="Toutes les attractions"
          count={attractions.length}
        >
          {cards(attractions.slice(0, 8), 4, 'attraction')}
        </EventRail>
      )}
    </div>
  );
}
