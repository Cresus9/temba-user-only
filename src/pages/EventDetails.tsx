import React, { useState, useEffect, useMemo, useRef } from 'react';
import { mapUnclaimedOrganizerToDisplay } from '../utils/organizerDisplay';
import { useParams, useNavigate, Link, useLocation } from 'react-router-dom';
import {
  CalendarBlank,
  CaretRight,
  ChatCircle,
  Clock,
  Copy,
  DeviceMobile,
  CreditCard,
  MapPin,
  SealCheck,
  WhatsappLogo,
} from '@phosphor-icons/react';
import { supabase } from '../lib/supabase-client';
import { useAuth } from '../context/AuthContext';
import { useEvents } from '../context/EventContext';
import { displayVenue, mapsSearchUrl, shortPlace } from '../utils/eventGeo';
import { formatCalendarDate, formatEventTime } from '../utils/formatters';
import { queryCache, TTL } from '../utils/queryCache';
import toast from 'react-hot-toast';
import { Event } from '../types/event';
import { canonicalEventTarget, eventPublicPath, eventPublicUrl, isEventUuid } from '../utils/eventPath';
import { trackViewContent } from '../lib/metaPixel';
import { ARTIST_ROLE_FR } from '../utils/artistSeo';
import PageSEO from '../components/SEO/PageSEO';
import NotFound from './NotFound';
import { buildEventJsonLd } from '../../netlify/edge-functions/lib/eventJsonLd';
import { eventDaySpan, eventSeoTitle, frDayRange } from '../../netlify/edge-functions/lib/eventSeo';
import { eventShareDescription } from '../../netlify/edge-functions/lib/eventOgShare';
import { flyerSrcSet, resizedImageUrl } from '../utils/imageUrl';
import EventTicketPanel, { heroPriceLine, hoursLine, ticketMode } from '../components/events/EventTicketPanel';
import CinemaTicketPanel from '../components/events/CinemaTicketPanel';
import { loadCinema } from '../services/cinemaService';
import { durationLabel, fcfa, lowestPrice, type FilmDetails, type Seance } from '../utils/cinema';
import DisplayCard from '../components/events/DisplayCard';
import { DetailHeroPrice } from '../components/events/EventCardPrice';
import AppBand from '../components/design/AppBand';
import OpenInAppBanner from '../components/events/OpenInAppBanner';
import { useEventSchedule } from '../hooks/useEventSchedule';
import { cityKey, cityName, dedupeEvents, eventBadges, isPastSpan, isWithinListingWindow, spanFor, spanFromDateRows } from '../utils/eventDisplay';
import { formatShowtime, formatShowtimeList, groupSlotsByDay, hasMultipleShowtimes, upcomingSlots } from '../utils/seanceSchedule';
import { categoryLabelFr } from '../utils/labels';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { isMetaInAppBrowser } from '../utils/inAppBrowser';
import SessionExpiredBanner from '../components/auth/SessionExpiredBanner';
import { useTranslation, useTx } from '../context/TranslationContext';
import { displayDayRange } from '../i18n/dates';

interface EventDate {
  id: string;
  date: string;
  start_time: string;
  end_time: string | null;
  status: string;
  capacity?: number | null;
  tickets_sold?: number | null;
}

// Organizer logo in the "Organisateur" card: shows organizer_profiles.logo_url
// (or public_profiles.avatar_url for organizers without a business profile),
// and falls back to the initial if there is no logo or the image fails to load.
function OrganizerAvatar({ name, logoUrl }: { name: string; logoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [logoUrl]);
  const showLogo = Boolean(logoUrl) && !failed;
  return (
    <span className={`grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-full border border-line font-display text-[18px] font-bold ${showLogo ? 'bg-white' : 'bg-surf'}`}>
      {showLogo ? (
        <img
          src={logoUrl as string}
          alt={name}
          className="h-full w-full object-contain"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        name.charAt(0)
      )}
    </span>
  );
}

function hasLoadedTicketTypes(event: Event | null | undefined): boolean {
  return Array.isArray(event?.ticket_types);
}

/** Prefer a previously fetched detail row (id or slug) that already includes ticket_types. */
function peekCachedEventDetail(lookup: string, listEvent?: Event): Event | null {
  const keys = new Set<string>([`event:${lookup}`]);
  if (listEvent?.id) keys.add(`event:${listEvent.id}`);
  const slug = listEvent?.slug?.trim();
  if (slug) keys.add(`event:${slug}`);
  for (const key of keys) {
    const hit = queryCache.peek<Event>(key);
    if (hit && hasLoadedTicketTypes(hit)) return hit;
  }
  return null;
}

function cacheEventDetail(event: Event) {
  queryCache.set(`event:${event.id}`, event, TTL.EVENT_DETAIL);
  const slug = event.slug?.trim();
  if (slug) queryCache.set(`event:${slug}`, event, TTL.EVENT_DETAIL);
}

async function fetchOrganizerProfile(organizerId: string | null, unclaimedOrganizerId?: string | null) {
  if (unclaimedOrganizerId) {
    const { data: unclaimed } = await supabase
      .from('unclaimed_organizers')
      .select('name, logo_url, slug, status')
      .eq('id', unclaimedOrganizerId)
      .eq('status', 'UNCLAIMED')
      .maybeSingle();

    if (unclaimed) {
      return mapUnclaimedOrganizerToDisplay(unclaimed);
    }
  }

  if (!organizerId) return null;

  const { data: orgProfile } = await supabase
    .from('organizer_profiles')
    .select('business_name, logo_url, slug, verification_status')
    .eq('organizer_id', organizerId)
    .maybeSingle();

  if (orgProfile) {
    return {
      ...orgProfile,
      verified: orgProfile.verification_status === 'VERIFIED',
    };
  }

  // Organizer hasn't set up a business profile yet — use profiles table
  const { data: baseProfile } = await supabase
    .from('public_profiles')
    .select('name, avatar_url')
    .eq('user_id', organizerId)
    .maybeSingle();
  if (!baseProfile) return null;
  return {
    business_name: baseProfile.name,
    logo_url: baseProfile.avatar_url ?? null,
    slug: null,
    verified: false,
    // Account name (public_profiles), not a business profile. It is
    // still the real organizer, so the Event JSON-LD uses it too.
    fromBaseProfile: true,
  };
}

async function fetchConfirmedArtists(eventId: string) {
  // Confirmed lineup only (also enforced by the public read policy).
  const lineupSelect = 'role, display_order, artists(id, name, slug, photo_url, genre, verified)';
  let { data: eaData, error: eaError } = await supabase
    .from('event_artists')
    .select(lineupSelect)
    .eq('event_id', eventId)
    .eq('status', 'confirmed')
    .order('display_order');
  if (eaError) {
    // Before the lineup migration there is no status column.
    ({ data: eaData } = await supabase
      .from('event_artists')
      .select(lineupSelect)
      .eq('event_id', eventId)
      .order('display_order'));
  }
  return eaData ?? [];
}

async function fetchVenueSummary(venueId: string) {
  const { data: venueData } = await supabase
    .from('venues')
    .select('id, name, slug, city, verified')
    .eq('id', venueId)
    .maybeSingle();
  if (!venueData) return null;
  const { data: svcData } = await supabase
    .rpc('get_venue_services', { p_venue_id: venueId, p_include_inactive: false });
  return {
    ...venueData,
    serviceCount: (svcData ?? []).length,
  };
}

async function fetchEventDates(eventId: string): Promise<EventDate[]> {
  const datesResult = await supabase
    .from('event_dates')
    .select('id, date, start_time, end_time, status, capacity, tickets_sold')
    .eq('event_id', eventId)
    .ilike('status', 'active')
    .order('date', { ascending: true });

  let datesData = datesResult.data;
  const datesError = datesResult.error;

  if (datesError || !datesData || datesData.length === 0) {
    const { data: allDates } = await supabase
      .from('event_dates')
      .select('id, date, start_time, end_time, status, capacity, tickets_sold')
      .eq('event_id', eventId)
      .order('date', { ascending: true });

    datesData =
      allDates?.filter(d => d.status && d.status.toLowerCase() === 'active') || [];
  }

  return datesData ?? [];
}

export default function EventDetails() {
  const { locale } = useTranslation();
  const tx = useTx();
  const { id, eventId } = useParams<{ id?: string; eventId?: string }>();
  const eventIdOrSlug = eventId || id;
  const navigate = useNavigate();
  const route = useLocation();
  const { user } = useAuth();
  const { getEvent, filteredEvents } = useEvents();
  const { kinds } = useEventSchedule(filteredEvents ?? []);
  const [event,         setEvent]         = useState<Event | null>(null);
  const [loading,       setLoading]       = useState(true);
  const [eventDates,    setEventDates]    = useState<EventDate[]>([]);
  /** Cinema category only: séances + film details (null = regular event page). */
  const [cinema, setCinema] = useState<{ seances: Seance[]; film: FilmDetails | null } | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [missing,       setMissing]       = useState(false);
  // Resized flyer failed: show the original file instead.
  const [heroOriginal, setHeroOriginal] = useState(false);
  // Keeps the flyer's space while it downloads so the title does not jump.
  const [heroLoaded, setHeroLoaded] = useState(false);
  // Phones: large poster on top, then title, date and venue, tickets right below.
  const phone = usePhoneLayout();
  // Facebook / Instagram in-app browser: no app banner above the tickets (it pushed VIP off the first screen).
  const metaInApp = useMemo(() => isMetaInAppBrowser(), []);
  const [venue,         setVenue]         = useState<{ id: string; name: string; slug: string | null; city: string | null; verified: boolean; serviceCount: number } | null>(null);

  // Another event's flyer starts fresh.
  useEffect(() => {
    setHeroOriginal(false);
    setHeroLoaded(false);
  }, [event?.image_url]);

  const viewedContent = useRef<string | null>(null);
  useEffect(() => {
    if (!event?.id || !Array.isArray(event.ticket_types)) return;
    const prices = event.ticket_types
      .map((ticket) => Number(ticket.price))
      .filter((price) => Number.isFinite(price) && price >= 0);
    const value = prices.length ? Math.min(...prices) : 0;
    const key = `${event.id}:${value}`;
    if (viewedContent.current === key) return;
    viewedContent.current = key;
    trackViewContent({ eventId: event.id, value, currency: event.currency });
  }, [event?.id, event?.currency, event?.ticket_types]);

  useEffect(() => {
    let cancelled = false;

    const fetchEvent = async () => {
      try {
        const lookup = eventIdOrSlug?.trim() ?? '';
        // An empty slug becomes `events?slug=eq.` and the request fails.
        if (!lookup) return;

        setEventDates([]);
        setVenue(null);

        // 1. Prefer a cached detail row that already has ticket_types.
        //    The home list copy from get-events often has no ticket_types field.
        const listEvent = getEvent(lookup);
        const cachedDetail = peekCachedEventDetail(lookup, listEvent);
        if (cachedDetail) {
          setEvent(cachedDetail);
          setLoading(false);
        } else if (listEvent) {
          setEvent(listEvent);
          setLoading(false);
        } else {
          setLoading(true);
        }

        const displayed = cachedDetail ?? listEvent ?? null;
        const displayedHasTickets = hasLoadedTicketTypes(displayed);

        // Skip the detail fetch only when the cached detail is complete AND
        // the event we are about to show already has ticket_types.
        if (
          cachedDetail
          && displayedHasTickets
          && (cachedDetail as any).organizer_profiles
        ) {
          const venueId: string | null = (cachedDetail as any).venue_id ?? null;
          const [datesResult, venueResult] = await Promise.allSettled([
            fetchEventDates(cachedDetail.id),
            venueId ? fetchVenueSummary(venueId) : Promise.resolve(null),
          ]);
          if (cancelled) return;
          if (datesResult.status === 'fulfilled' && datesResult.value.length > 0) {
            setEventDates(datesResult.value);
          }
          if (venueResult.status === 'fulfilled' && venueResult.value) {
            setVenue(venueResult.value);
          }
          return;
        }

        // Always fetch when ticket_types are missing, even if a slug cache hit exists.
        let query = supabase
          .from('events')
          .select(`
            *,
            ticket_types (
              id,
              name,
              description,
              price,
              quantity,
              available,
              max_per_order,
              sales_enabled,
              event_date_id
            )
          `);
        query = isEventUuid(lookup)
          ? query.eq('id', lookup)
          : query.eq('slug', lookup);

        const { data, error } = await query.maybeSingle();

        if (error) throw error;
        if (cancelled) return;
        // Unknown or unpublished: show the real 404 page (noindex) on this URL
        // instead of bouncing to /events, which Google reads as a soft 404.
        if (!data || (data.status !== 'PUBLISHED' && !user)) {
          setEvent(null);
          setMissing(true);
          setLoading(false);
          return;
        }
        setMissing(false);

        // Show ticket tiers as soon as this query returns — do not wait for
        // organizer, artists, venue, or dates.
        const ticketReady = { ...(data as Event) };
        if (!Array.isArray(ticketReady.ticket_types)) {
          ticketReady.ticket_types = [];
        }
        cacheEventDetail(ticketReady);
        setEvent(ticketReady);
        setLoading(false);

        const organizerId: string | null = (data as any).organizer_id ?? null;
        const unclaimedOrganizerId: string | null = (data as any).unclaimed_organizer_id ?? null;
        const venueId: string | null = (data as any).venue_id ?? null;

        const venuePromise = venueId ? fetchVenueSummary(venueId) : Promise.resolve(null);

        const [organizerResult, artistsResult, venueResult, datesResult] = await Promise.allSettled([
          organizerId || unclaimedOrganizerId ? fetchOrganizerProfile(organizerId, unclaimedOrganizerId) : Promise.resolve(null),
          fetchConfirmedArtists(data.id),
          venuePromise,
          fetchEventDates(data.id),
        ]);

        if (cancelled) return;

        const enrichedEvent = { ...ticketReady } as any;
        if (organizerResult.status === 'fulfilled' && organizerResult.value) {
          enrichedEvent.organizer_profiles = organizerResult.value;
        }
        if (artistsResult.status === 'fulfilled') {
          enrichedEvent.event_artists = artistsResult.value;
        }
        cacheEventDetail(enrichedEvent);
        setEvent(enrichedEvent);

        if (venueResult.status === 'fulfilled' && venueResult.value) {
          setVenue(venueResult.value);
        }
        if (datesResult.status === 'fulfilled' && datesResult.value.length > 0) {
          setEventDates(datesResult.value);
        }

      } catch (err) {
        if (cancelled) return;
        console.error("Erreur lors du chargement de l'événement:", err);
        toast.error(tx("Échec du chargement des détails de l'événement"));
        navigate('/events');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchEvent();
    return () => { cancelled = true; };
  }, [eventIdOrSlug, user, navigate]);

  useEffect(() => {
    let cancelled = false;
    setCinema(null);
    if (!event?.id || event.is_permanent) return;
    loadCinema(event.id)
      .then((data) => { if (!cancelled) setCinema(data); })
      .catch(() => { if (!cancelled) setCinema(null); });
    return () => { cancelled = true; };
  }, [event?.id, event?.is_permanent]);

  useEffect(() => {
    if (!event?.id) return;
    const target = canonicalEventTarget(route.pathname, route.search, route.hash, eventPublicPath(event));
    if (target) navigate(target, { replace: true });
  }, [event, route.hash, route.pathname, route.search, navigate]);

  const eventUrl = useMemo(
    () => (event?.id ? eventPublicUrl(event) : undefined),
    [event]
  );

  const ogImage = useMemo(() => {
    if (!event?.image_url) return undefined;
    return event.image_url.startsWith('http')
      ? event.image_url
      : `https://tembas.com${event.image_url}`;
  }, [event?.image_url]);

  const eventSchema = useMemo(() => {
    if (!event || !eventUrl) return undefined;
    const org = (event as any).organizer_profiles;
    const ea = (event as any).event_artists;
    const performers = Array.isArray(ea)
      ? ea.map((row: any) => row.artists).filter((a: any) => a?.name).map((a: any) => ({ name: a.name, slug: a.slug }))
      : [];
    return buildEventJsonLd(event as any, {
      url: eventUrl,
      image: ogImage ?? null,
      // organizer_profiles.business_name, else the organizer's account name
      // (public_profiles.name). Never an invented organizer.
      organizer: String(org?.business_name ?? '').trim()
        ? { name: String(org.business_name).trim(), url: org.slug ? `https://tembas.com/organizers/${org.slug}` : null }
        : null,
      venue: venue ? { name: venue.name, city: venue.city } : null,
      performers,
      dates: eventDates,
    });
  }, [event, eventUrl, ogImage, venue, eventDates]);

  const breadcrumbSchema = useMemo(() => {
    if (!eventUrl || !event?.title) return undefined;
    return {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Accueil', item: 'https://tembas.com/' },
        { '@type': 'ListItem', position: 2, name: 'Événements', item: 'https://tembas.com/events' },
        { '@type': 'ListItem', position: 3, name: event.title, item: eventUrl },
      ],
    };
  }, [event?.title, eventUrl]);

  const structuredData = useMemo(() => {
    const data = [];
    if (breadcrumbSchema) data.push(breadcrumbSchema);
    if (eventSchema) data.push(eventSchema);
    return data.length ? data : undefined;
  }, [breadcrumbSchema, eventSchema]);

  // "Alif Naaba — Ouagadougou, 26 décembre 2026": same title as the crawler HTML.
  const seoTitle = useMemo(() => (event ? eventSeoTitle(event as any, eventDates) : undefined), [event, eventDates]);

  const description = useMemo(() => {
    if (!event) return undefined;
    const span = eventDaySpan(event as any, eventDates);
    const when = event.is_permanent ? 'Ouvert toute l’année' : span.first ? frDayRange(span.first, span.last) : '';
    return eventShareDescription({
      title: event.title,
      description: event.description?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      dateLabel: when,
      location: shortPlace(event.location, event.city).label,
    });
  }, [event, eventDates]);

  const shareWhatsApp = () => {
    if (!event) return;
    const url = eventUrl ?? window.location.href;
    window.open(`https://wa.me/?text=${encodeURIComponent(`${event.title} ${url}`)}`, '_blank', 'noopener,noreferrer');
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(eventUrl ?? window.location.href);
      toast.success(tx('Lien copié'));
    } catch {
      toast.error(tx('Le lien n’a pas pu être copié'));
    }
  };

  const addToCalendar = () => {
    if (!event) return;
    const start = `${(event.date || '').replace(/-/g, '')}T${(formatEventTime(event.time) || '20:00').replace(':', '')}00`;
    const place = displayVenue(event.location, event.city).label;
    const href = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(event.title)}&dates=${start}/${start}&location=${encodeURIComponent(place)}&details=${encodeURIComponent(eventUrl || '')}`;
    window.open(href, '_blank', 'noopener,noreferrer');
  };

  if (loading) {
    return (
      // Holds the screen while the event loads so the footer does not jump up and down.
      <div className="mx-auto min-h-[100vh] max-w-[1200px] px-5 py-16">
        <div className="h-8 w-48 animate-pulse rounded bg-surf" />
        <div className="mt-6 h-64 animate-pulse rounded-2xl bg-surf" />
      </div>
    );
  }

  if (!event && missing) return <NotFound />;

  if (!event) {
    return (
      <div className="px-4 py-20 text-center">
        <h2 className="font-display text-[28px] font-bold text-ink">{tx("Événement introuvable")}</h2>
        <Link to="/events" className="mt-4 inline-flex h-11 items-center rounded-[10px] bg-brand px-5 text-[15px] font-semibold text-white">{tx("Voir les événements")}</Link>
      </div>
    );
  }

  const tz = 'Africa/Ouagadougou';
  const place = displayVenue(event.location, event.city || venue?.city);
  const mode = ticketMode(event, eventDates);
  const span = spanFromDateRows(event, eventDates);
  const badges = eventBadges(event, span);
  const kind = kinds.get(event.id);
  const ticketsPending = event.ticket_types === undefined;
  const cinemaFrom = cinema && !ticketsPending ? lowestPrice(cinema.seances, (event.ticket_types ?? []).map((t) => t.id)) : null;
  const cinemaPriceLine = cinema && cinemaFrom != null && mode !== 'none'
    ? tx(`Dès ${fcfa(cinemaFrom)}${mode === 'soon' ? ' · vente pas encore ouverte' : ''}`)
    : '';
  const film = cinema?.film ?? null;
  const filmFacts = film
    ? [
        film.duration_minutes ? ['Durée', durationLabel(film.duration_minutes)] : null,
        film.age_rating ? ['Public', film.age_rating === 'TP' ? 'Tous publics' : film.age_rating] : null,
        film.original_language ? ['Langue', film.original_language] : null,
        film.genres?.length ? ['Genre', film.genres.join(', ')] : null,
        film.directors?.length ? ['Réalisation', film.directors.join(' et ')] : null,
        film.cast_names?.length ? ['Avec', film.cast_names.join(', ')] : null,
        film.production ? ['Production', film.production] : null,
      ].filter(Boolean) as [string, string][]
    : [];
  const kindLabel = kind === 'concert' ? 'Concert' : kind === 'festival' ? 'Festival' : kind === 'cinema' ? 'Cinéma' : event.is_permanent ? 'Attraction' : '';
  const cinemaUpcoming = (cinema?.seances ?? [])
    .filter((row) => row.state !== 'past' && isWithinListingWindow(row.date, new Date(), row.start_time, row.end_time, event.timezone))
    .map((row) => ({ id: row.id, date: row.date, start_time: row.start_time, end_time: row.end_time }));
  const visibleDates = cinemaUpcoming.length ? cinemaUpcoming : upcomingSlots(eventDates, new Date(), event.timezone);
  const scheduleDates = visibleDates.length ? visibleDates : eventDates;
  const daySpan = eventDaySpan({ date: event.date }, scheduleDates);
  const when = event.is_permanent
    ? 'Ouvert tous les jours'
    : daySpan.first && daySpan.last && daySpan.first !== daySpan.last
      ? (locale === 'en' ? displayDayRange(daySpan.first, daySpan.last) : frDayRange(daySpan.first, daySpan.last))
      : formatCalendarDate(scheduleDates[0]?.date || event.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, tz);
  const clock = formatShowtimeList(scheduleDates) || formatEventTime(scheduleDates[0]?.start_time || event.time);
  // "sam. 19 déc. → dim. 20 déc." like the app. formatCalendarDate reads the ISO day without new Date("YYYY-MM-DD").
  const firstDay = scheduleDates[0]?.date || event.date;
  const lastDay = scheduleDates.length > 1 ? scheduleDates[scheduleDates.length - 1].date : null;
  const shortWhen = (iso: string | null | undefined) => formatCalendarDate(iso, { weekday: 'short', day: 'numeric', month: 'short' }, tz);
  const phoneWhen = event.is_permanent
    ? 'Ouvert tous les jours'
    : lastDay && lastDay.split('T')[0] !== String(firstDay || '').split('T')[0]
      ? `${shortWhen(firstDay)} → ${shortWhen(lastDay)}`
      : shortWhen(firstDay);
  const groupedSchedule = hasMultipleShowtimes(scheduleDates);
  const scheduleGroups = groupSlotsByDay(scheduleDates);
  const artists = ([...((event as any).event_artists || [])] as any[])
    .sort((a, b) => (a.display_order ?? 99) - (b.display_order ?? 99))
    .map((row) => ({ ...row.artists, role: row.role }))
    .filter((artist) => artist?.id);
  const org = (event as any).organizer_profiles;
  const city = cityName(cityKey(event)) || place.city || 'Ouagadougou';
  const titleKey = event.title.toLowerCase().replace(/\s+/g, ' ').trim();
  const sameShow = (title: string) => {
    const other = title.toLowerCase().replace(/\s+/g, ' ').trim();
    if (other === titleKey) return true;
    const [short, long] = titleKey.length < other.length ? [titleKey, other] : [other, titleKey];
    return short.length > 12 && long.startsWith(short);
  };
  const related = dedupeEvents(filteredEvents ?? [])
    .filter((item) => item.id !== event.id && !sameShow(item.title))
    .filter((item) => cityKey(item) === cityKey(event))
    .filter((item) => !kind || kinds.get(item.id) === kind || kind === 'other')
    .filter((item) => item.is_permanent || !isPastSpan(spanFor(item)))
    .slice(0, 8);
  const maps = mapsSearchUrl([place.venue, place.city].filter(Boolean).join(' '));

  return (
    <div className="min-w-0 bg-white pb-24 lg:pb-0">
      {eventUrl && (
        <PageSEO
          title={seoTitle || event.title}
          description={description}
          canonicalUrl={eventUrl}
          ogType="event"
          ogImage={ogImage}
          structuredData={structuredData}
        />
      )}

      <section className="relative overflow-hidden bg-[#14162B] text-white">
        {event.image_url && (
          <img
            src={(!heroOriginal && resizedImageUrl(event.image_url, 64, 50)) || event.image_url}
            onError={() => setHeroOriginal(true)}
            alt=""
            aria-hidden
            decoding="async"
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-[40px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#14162B] via-[#14162B]/75 to-[#14162B]/40" />
        {phone ? (
          <div className="relative px-5 pb-3 pt-2.5">
            <div className="flex flex-col items-center gap-2.5">
              {event.image_url ? (
                <img
                  src={event.image_url}
                  srcSet={heroOriginal ? undefined : flyerSrcSet(event.image_url, [360, 480, 640, 960, 1280])}
                  sizes="90vw"
                  onLoad={() => setHeroLoaded(true)}
                  onError={() => (heroOriginal ? setHeroLoaded(true) : setHeroOriginal(true))}
                  alt={tx(`Affiche ${event.title}`)}
                  decoding="async"
                  className={`mx-auto max-h-[210px] w-auto max-w-full rounded-[12px] object-contain shadow-[0_8px_28px_rgba(0,0,0,0.35)] ${heroLoaded ? '' : 'min-h-[210px]'}`}
                />
              ) : null}
              <div className="w-full min-w-0 text-white [&_h1]:!text-white [&_p]:!text-white">
                {kindLabel && <p className="text-[12px] font-semibold uppercase tracking-[0.04em] !text-white/70">{tx(categoryLabelFr(kindLabel))}</p>}
                <h1 className="mt-0.5 font-display text-[21px] font-bold leading-[1.12] tracking-[-0.02em] !text-white">{event.title}</h1>
                <p className="mt-2 flex items-start gap-1.5 text-[14px] leading-snug !text-white">
                  <CalendarBlank size={16} className="mt-0.5 shrink-0" />
                  <span>{tx(phoneWhen)}{clock && !event.is_permanent ? ` · ${clock}` : ''}</span>
                </p>
                <p className="mt-1 flex items-start gap-1.5 text-[14px] leading-snug !text-white">
                  <MapPin size={16} className="mt-0.5 shrink-0" />
                  <span className="min-w-0">{tx(place.label)}</span>
                </p>
              </div>
            </div>
          </div>
        ) : (
        <div className="relative px-5 py-6 min-[1280px]:px-16 min-[1280px]:py-8 min-[1440px]:px-20 lg:pr-[460px]">
          <nav aria-label={tx("Fil d'Ariane")} className="flex flex-wrap items-center gap-1.5 text-[13px] text-white/70">
            <Link to="/" className="hover:text-white">{tx("Accueil")}</Link>
            <CaretRight size={12} />
            <Link to="/events" className="hover:text-white">{tx("Événements")}</Link>
            {place.city && (<><CaretRight size={12} /><span>{place.city}</span></>)}
            <CaretRight size={12} />
            <span className="truncate text-white">{event.title}</span>
          </nav>
          <div className="mt-6 flex flex-col gap-6 sm:flex-row sm:items-end">
            <img
              src={event.image_url || ''}
              srcSet={heroOriginal ? undefined : flyerSrcSet(event.image_url, [360, 480, 640, 960, 1280])}
              sizes="(min-width: 640px) 340px, 100vw"
              onLoad={() => setHeroLoaded(true)}
              onError={() => (heroOriginal ? setHeroLoaded(true) : setHeroOriginal(true))}
              alt={tx(`Affiche ${event.title}`)}
              className={`max-h-[340px] w-auto max-w-full rounded-[10px] object-contain sm:max-h-[425px] sm:max-w-[340px] ${heroLoaded ? '' : 'min-h-[340px] sm:min-h-[425px]'}`} />
            <div className="min-w-0 pb-1 text-white [&_h1]:!text-white [&_p]:!text-white">
              <div className="flex flex-wrap items-center gap-2">
                {badges.map((badge) => (
                  <span key={badge.label} className={`rounded-md px-2 py-1 text-[12px] font-semibold ${badge.kind === 'featured' ? 'bg-[#F6B84A] text-ink' : 'bg-white/15 text-white'}`}>{tx(badge.label)}</span>
                ))}
                {kindLabel && <span className="text-[13px] font-semibold text-white/75">{tx(categoryLabelFr(kindLabel))}</span>}
              </div>
              <h1 className="mt-3 font-display text-[28px] font-bold leading-[1.05] tracking-[-0.03em] !text-white min-[1280px]:text-[38px] min-[1440px]:text-[44px]">{event.title}</h1>
              <p className="mt-4 flex items-center gap-2 text-[16px] !text-white"><CalendarBlank size={18} /> {tx(when)}</p>
              {clock && !event.is_permanent && (
                <p className="mt-2 flex items-start gap-2 text-[16px] !text-white">
                  <Clock size={18} className="mt-0.5" />
                  <span>{clock}<small className="mt-0.5 block text-[12.5px] text-white/65">{tx("Heure de Ouagadougou")}</small></span>
                </p>
              )}
              <p className="mt-2 flex items-center gap-2 text-[16px] !text-white"><MapPin size={18} /> {tx(place.label)}</p>
              <p className="mt-4 text-[18px] font-semibold !text-white">
                {ticketsPending
                  ? <span className="inline-block h-5 w-36 animate-pulse rounded bg-white/20" aria-hidden />
                  : (cinemaPriceLine ? tx(cinemaPriceLine) : '') || <DetailHeroPrice event={event} mode={mode} fallback={heroPriceLine(event, mode)} />}
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" onClick={shareWhatsApp} className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-white/10 px-3 text-[14px] font-semibold text-white"><WhatsappLogo size={16} /> {tx("Partager")}</button>
                {!event.is_permanent && (
                  <button type="button" onClick={addToCalendar} className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-white/10 px-3 text-[14px] font-semibold text-white"><CalendarBlank size={16} /> {tx("Ajouter au calendrier")}</button>
                )}
                <button type="button" onClick={copyLink} className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-white/10 px-3 text-[14px] font-semibold text-white"><Copy size={16} /> {tx("Copier le lien")}</button>
              </div>
            </div>
          </div>
        </div>
        )}
      </section>

      {!metaInApp && <OpenInAppBanner />}

      <div className="px-5 pt-4 min-[1280px]:px-16 min-[1440px]:px-20">
        <SessionExpiredBanner guestCheckout />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-8 px-5 pt-6 max-md:pt-4 min-[1280px]:grid-cols-[minmax(0,1fr)_380px] min-[1280px]:px-16 min-[1440px]:grid-cols-[minmax(0,1fr)_400px] min-[1440px]:px-20">
        <div className="order-2 min-w-0 space-y-10 min-[1280px]:order-1">
          {phone && (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={shareWhatsApp} className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-line px-3 text-[14px] font-semibold"><WhatsappLogo size={16} /> {tx("Partager")}</button>
              {!event.is_permanent && (
                <button type="button" onClick={addToCalendar} className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-line px-3 text-[14px] font-semibold"><CalendarBlank size={16} /> {tx("Calendrier")}</button>
              )}
              <button type="button" onClick={copyLink} className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-line px-3 text-[14px] font-semibold"><Copy size={16} /> {tx("Copier le lien")}</button>
            </div>
          )}
          {event.description && (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("À propos")}</h2>
              <p className={`mt-3 whitespace-pre-line text-[15.5px] leading-relaxed text-ink-2 ${aboutOpen ? '' : 'overflow-hidden'}`} style={aboutOpen ? undefined : { display: '-webkit-box', WebkitLineClamp: 9, WebkitBoxOrient: 'vertical' }}>{event.description}</p>
              <button type="button" onClick={() => setAboutOpen((open) => !open)} className="mt-2 text-[14px] font-semibold text-brand">{aboutOpen ? tx('Réduire') : tx('Lire la suite')}</button>
            </section>
          )}

          {artists.length > 0 && (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("À l’affiche")}</h2>
              <div className="mt-4 flex flex-wrap gap-3">
                {artists.map((artist) => (
                  <Link key={artist.id} to={`/artists/${artist.slug || artist.id}`} className="flex items-center gap-3 rounded-2xl border border-line px-3 py-2">
                    {artist.photo_url ? <img src={resizedImageUrl(artist.photo_url, 144) || artist.photo_url} onError={(e) => { if (e.currentTarget.src !== artist.photo_url) e.currentTarget.src = artist.photo_url; }} alt="" width={48} height={48} loading="lazy" decoding="async" className="h-12 w-12 rounded-full object-cover" /> : <span className="grid h-12 w-12 place-items-center rounded-full bg-surf font-semibold">{artist.name?.charAt(0)}</span>}
                    <span>
                      <b className="block text-[15px]">{artist.name}</b>
                      <small className="text-[13px] text-ink-3">{[tx(ARTIST_ROLE_FR[artist.role] || artist.role), artist.genre].filter(Boolean).join(' · ')}</small>
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {filmFacts.length > 0 && (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("Le film")}</h2>
              <dl className="mt-3 grid gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-2">
                {filmFacts.map(([label, value]) => (
                  <div key={label} className="bg-white px-4 py-3">
                    <dt className="text-[12px] text-ink-3">{tx(label)}</dt>
                    <dd className="mt-0.5 text-[14.5px] font-semibold">{tx(value)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {event.is_permanent ? (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("Horaires")}</h2>
              <p className="mt-2 text-[15px] text-ink-2">{tx(hoursLine(eventDates))}</p>
              <p className="text-[13px] text-ink-3">{tx("Heures de Ouagadougou.")}</p>
            </section>
          ) : !cinema && scheduleDates.length > 1 && mode !== 'open' && (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">
                {groupedSchedule ? 'Séances prévues' : 'Dates & horaires'}
              </h2>
              <p className="mt-1 text-[13px] text-ink-3">{tx("Heures de Ouagadougou.")}</p>
              {groupedSchedule ? (
                <div className="mt-3 space-y-4">
                  {scheduleGroups.map((group) => (
                    <div key={group.day}>
                      <p className="text-[15px] font-semibold capitalize">{formatCalendarDate(group.day, { weekday: 'long', day: 'numeric', month: 'long' }, tz)}</p>
                      <div className="mt-1 divide-y divide-line border-y border-line">
                        {group.slots.map((row) => (
                          <div key={row.id} className="flex items-center justify-between py-3 text-[15px]">
                            <span>{formatShowtime(row.start_time)}</span>
                            <span className="text-ink-3">{row.end_time ? `→ ${formatShowtime(row.end_time)}` : ''}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3 divide-y divide-line border-y border-line">
                  {scheduleDates.map((row) => (
                    <div key={row.id} className="flex items-center justify-between py-3 text-[15px]">
                      <span>{formatCalendarDate(row.date, { weekday: 'long', day: 'numeric', month: 'long' }, tz)}</span>
                      <span className="text-ink-3">{formatShowtime(row.start_time)}{row.end_time ? ` → ${formatShowtime(row.end_time)}` : ''}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section>
            <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("Lieu")}</h2>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line px-4 py-4">
              <p className="flex items-start gap-2"><MapPin size={18} className="mt-0.5 text-brand" /><span><b className="block">{place.venue}</b><span className="text-[14px] text-ink-3">{place.city}</span></span></p>
              <div className="flex gap-2">
                <a href={maps} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center rounded-[10px] border border-line px-3 text-[14px] font-semibold">{tx("Ouvrir dans Maps")}</a>
                {venue?.slug && <Link to={`/venues/${venue.slug}`} className="inline-flex h-10 items-center rounded-[10px] border border-line px-3 text-[14px] font-semibold">{tx("Voir le lieu")}</Link>}
              </div>
            </div>
          </section>

          {org?.business_name && (
            <section>
              <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("Organisateur")}</h2>
              <div className="mt-3 flex items-center justify-between gap-3">
                <p className="flex items-center gap-3">
                  <OrganizerAvatar name={org.business_name} logoUrl={org.logo_url} />
                  <span><b className="block">{org.business_name}</b><span className="text-[14px] text-ink-3">{org.verified ? tx('Organisateur vérifié') : tx('Organisateur')}</span></span>
                </p>
                {org.slug && <Link to={`/organizers/${org.slug}`} className="text-[14px] font-semibold text-brand">{tx("Voir ses événements")}</Link>}
              </div>
            </section>
          )}

          <section>
            <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx("Infos pratiques")}</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <p className="flex gap-3 text-[14.5px]"><DeviceMobile size={20} className="shrink-0 text-brand" /><span><b className="block">{tx("Billet sur votre téléphone")}</b>{tx("Un QR par billet, à présenter à l’entrée, même sans réseau.")}</span></p>
              <p className="flex gap-3 text-[14.5px]"><CreditCard size={20} className="shrink-0 text-brand" /><span><b className="block">{tx("Paiement en FCFA")}</b>{tx("Orange Money, Moov Money ou carte.")}</span></p>
              <p className="flex gap-3 text-[14.5px]"><SealCheck size={20} className="shrink-0 text-brand" /><span><b className="block">{tx("Prix officiel")}</b>{tx("Billets vendus par l’organisateur, au prix officiel.")}</span></p>
              <p className="flex gap-3 text-[14.5px]"><ChatCircle size={20} className="shrink-0 text-brand" /><span><b className="block">{tx("Une question ?")}</b>{tx("WhatsApp Temba 7j/7 · +226 74 75 08 15.")}</span></p>
            </div>
          </section>

          {related.length > 0 && (
            <section className="max-w-full min-w-0">
              <div className="mb-3 flex items-end justify-between">
                <h2 className="font-display text-[20px] font-bold min-[1280px]:text-[24px]">{tx(kind === 'concert' ? `Autres concerts à ${city}` : `Aussi à ${city}`)}</h2>
                <Link to="/events" className="text-[14px] font-semibold text-brand">{tx("Tout voir")}</Link>
              </div>
              <div className="flex min-w-0 snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain pb-2 [scrollbar-width:none] [touch-action:pan-x_pan-y] [&::-webkit-scrollbar]:hidden">
                {related.map((item, index) => (
                  <DisplayCard key={item.id} event={item} span={spanFor(item)} width={236} eager={index < 3} />
                ))}
              </div>
            </section>
          )}

        </div>

        <aside className="order-1 min-w-0 min-[1280px]:sticky min-[1280px]:top-24 min-[1280px]:order-2 min-[1280px]:-mt-64">
          {cinema && !ticketsPending ? (
            <CinemaTicketPanel event={event} seances={cinema.seances} venueLabel={[place.venue, place.city].filter(Boolean).join(', ')} />
          ) : (
            <EventTicketPanel event={event} dates={eventDates} />
          )}
          {metaInApp && <div className="mt-4 overflow-hidden rounded-[14px] border border-line"><OpenInAppBanner /></div>}
        </aside>
      </div>

      <section className="px-5 pb-16 pt-12 min-[1280px]:px-16 min-[1440px]:px-20">
        <AppBand />
      </section>
    </div>
  );
}
