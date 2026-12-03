import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from '@phosphor-icons/react';
import { supabase } from '../../lib/supabase-client';
import { localTodayYmd, parseLocalDate } from '../../utils/formatters';
import { eventPublicPath } from '../../utils/eventPath';
import { useEvents } from '../../context/EventContext';
import { Event } from '../../types/event';

const MAX = 8;

type Card = {
  id: string;
  name: string;
  slug: string;
  photo_url: string;
  nextTitle: string;
  nextDate: string;
  nextTs: number;
  eventId: string;
  eventSlug?: string | null;
};

export default function ArtistsHighlight() {
  const { events, loading: eventsLoading } = useEvents();
  const [items, setItems] = useState<Card[]>([]);
  const [loading, setLoading] = useState(true);

  const upcomingById = useMemo(() => {
    const today = localTodayYmd();
    const map = new Map<string, Event>();
    for (const e of events) {
      if (e.is_permanent || !e.date || e.date < today) continue;
      map.set(e.id, e);
    }
    return map;
  }, [events]);

  useEffect(() => {
    if (eventsLoading) return;

    const eventIds = [...upcomingById.keys()];
    if (eventIds.length === 0) {
      setItems([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      const { data: links, error: linkErr } = await supabase
        .from('event_artists')
        .select('event_id, artist_id')
        .in('event_id', eventIds.slice(0, 80));

      if (cancelled) return;
      if (linkErr || !links?.length) {
        setItems([]);
        setLoading(false);
        return;
      }

      const artistIds = [...new Set(links.map((r) => r.artist_id).filter(Boolean))];
      const { data: artists, error: artistErr } = await supabase
        .from('artists')
        .select('id, name, slug, photo_url')
        .in('id', artistIds);

      if (cancelled) return;
      if (artistErr || !artists?.length) {
        setItems([]);
        setLoading(false);
        return;
      }

      const byArtist = new Map<string, (typeof artists)[number]>(
        artists.map((a) => [a.id, a])
      );
      const cards = new Map<string, Card>();

      for (const link of links) {
        const artist = byArtist.get(link.artist_id);
        const event = upcomingById.get(link.event_id);
        const photo = artist?.photo_url?.trim();
        if (!artist?.id || !artist.slug || !photo || !event?.date) continue;
        const ts = parseLocalDate(String(event.date).split('T')[0]).getTime();
        const existing = cards.get(artist.id);
        if (!existing || ts < existing.nextTs) {
          cards.set(artist.id, {
            id: artist.id,
            name: artist.name,
            slug: artist.slug,
            photo_url: photo,
            nextTitle: event.title,
            nextDate: event.date,
            nextTs: ts,
            eventId: event.id,
            eventSlug: event.slug,
          });
        }
      }

      setItems(
        [...cards.values()]
          .sort((x, y) => x.nextTs - y.nextTs || x.name.localeCompare(y.name, 'fr'))
          .slice(0, MAX)
      );
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [eventsLoading, upcomingById]);

  if (!loading && !eventsLoading && items.length === 0) return null;

  return (
    <section>
      <div className="mb-5 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-ink-mute">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" />
            Scène
          </p>
          <h2 className="font-display text-[20px] font-bold tracking-tight text-ink md:text-[28px]">Artistes à l’affiche</h2>
          <p className="mt-1 text-[13px] text-ink-mute md:text-[14px]">Les artistes avec une prochaine date, et une photo.</p>
        </div>
        <Link
          to="/artists"
          className="inline-flex shrink-0 items-center gap-1 text-[13px] font-semibold text-brand hover:text-brand-700 md:text-[14px]"
        >
          Tous les artistes
          <ArrowRight size={15} weight="bold" />
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {loading || eventsLoading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex animate-pulse items-center gap-3 rounded-xl2 border border-line bg-paper p-3 shadow-card">
                <div className="h-16 w-16 shrink-0 rounded-lg bg-line" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-4 w-1/3 rounded bg-line" />
                  <div className="h-3 w-1/2 rounded bg-line" />
                </div>
              </div>
            ))
          : items.map((a) => {
              const d = parseLocalDate(String(a.nextDate).split('T')[0]);
              const day = String(d.getDate()).padStart(2, '0');
              const month = d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
              const weekday = d.toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '');
              return (
                <Link
                  key={a.id}
                  to={eventPublicPath({ id: a.eventId, slug: a.eventSlug })}
                  className="group flex items-center gap-3 rounded-xl2 border border-line bg-paper p-3 shadow-card transition-colors hover:border-brand/40 hover:shadow-card-hover"
                >
                  <div className="hidden w-12 shrink-0 flex-col items-center justify-center sm:flex">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-ink-mute">{weekday}</span>
                    <span className="mt-0.5 font-display text-[22px] font-bold leading-none tabular-nums text-ink">{day}</span>
                    <span className="mt-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-accent">{month}</span>
                  </div>
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-cream sm:h-[4.5rem] sm:w-[4.5rem]">
                    <img
                      src={a.photo_url}
                      alt={`${a.name}, concert et billets`}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-ink-mute sm:hidden">
                      {weekday} {day} {month}
                    </p>
                    <h3 className="truncate font-display text-[15px] font-bold tracking-tight text-ink">{a.name}</h3>
                    <p className="truncate text-[13px] text-ink-mute">{a.nextTitle}</p>
                  </div>
                  <span className="hidden shrink-0 items-center gap-1 rounded-xl2 bg-brand px-3.5 py-2 text-[13px] font-semibold text-paper sm:inline-flex">
                    Billets
                    <ArrowRight size={14} weight="bold" />
                  </span>
                </Link>
              );
            })}
      </div>
    </section>
  );
}
