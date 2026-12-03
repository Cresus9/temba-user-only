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
      <div className="mb-4 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-[20px] font-bold tracking-[-0.025em] md:text-[26px]">Artistes à l’affiche</h2>
          <p className="mt-1 text-[13px] text-ink-3 md:text-[14.5px]">Les artistes avec une prochaine date, et une photo.</p>
        </div>
        <Link
          to="/artists"
          className="inline-flex shrink-0 items-center gap-1 text-[13.5px] font-semibold text-brand md:text-[14.5px]"
        >
          Tous les artistes
          <ArrowRight size={15} weight="bold" />
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-4 md:gap-x-6 md:gap-y-8">
        {loading || eventsLoading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="min-w-0 animate-pulse">
                <div className="aspect-square rounded-lg bg-surf" />
                <div className="mt-4 h-4 w-2/3 rounded bg-surf" />
                <div className="mt-2 h-3 w-1/2 rounded bg-surf" />
              </div>
            ))
          : items.map((a) => {
              const d = parseLocalDate(String(a.nextDate).split('T')[0]);
              const when = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '');
              return (
                <Link key={a.id} to={eventPublicPath({ id: a.eventId, slug: a.eventSlug })} className="block min-w-0">
                  <span className="block aspect-square overflow-hidden rounded-lg bg-surf">
                    <img
                      src={a.photo_url}
                      alt={`${a.name}, concert et billets`}
                      className="h-full w-full object-cover object-[50%_25%]"
                    />
                  </span>
                  <span className="mt-4 block font-display text-[17px] font-semibold leading-6">{a.name}</span>
                  <span className="mt-1 block text-[14px] font-semibold text-brand">{when}</span>
                  <span className="mt-0.5 block truncate text-[14px] leading-5 text-ink-3">{a.nextTitle}</span>
                </Link>
              );
            })}
      </div>
    </section>
  );
}
