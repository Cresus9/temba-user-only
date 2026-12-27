import React, { useState } from 'react';
import { useLocation, useNavigate, Link, Navigate } from 'react-router-dom';
import { ArrowLeft, Film, ShieldCheck } from 'lucide-react';
import CheckoutChrome from '../components/checkout/CheckoutChrome';
import { displayVenue } from '../utils/eventGeo';
import { formatCalendarDate, formatEventTime } from '../utils/formatters';
import { supabase } from '../lib/supabase-client';
import { useAuth } from '../context/AuthContext';
import CheckoutForm from '../components/checkout/CheckoutForm';
import AddonSelector from '../components/tickets/AddonSelector';
import FoodMenuSelector from '../components/food/FoodMenuSelector';
import PageSEO from '../components/SEO/PageSEO';
import { computeAddonsTotal, type AddonSelection } from '../services/addonService';
import { computeFoodTotal, type FoodSelection, type FoodMenuCategory } from '../services/foodMenuService';
import { guestRedirectForOrder } from '../services/guestTicketService';
import { eventPublicPath } from '../utils/eventPath';
import { recordCheckoutStart } from '../services/abandonedCheckout';
import { useEvents } from '../context/EventContext';
import { formatCheckoutPrice } from '../utils/formatters';
import { distinctDateIds, sanitizeAllocations, type LineAllocation } from '../utils/lineAllocations';
import { fetchSeancePrices, rememberOrderSeance, ticketSeances, type TicketSeance } from '../services/cinemaService';
import { withSeancePrices } from '../utils/cinema';
import SessionExpiredBanner from '../components/auth/SessionExpiredBanner';

interface CheckoutState {
  tickets: { [key: string]: number };
  totals: {
    subtotal: number;
    processingFee: number;
    total: number;
  };
  currency: string;
  eventId: string;
  eventSlug?: string | null;
  eventDateId?: string | null;
  /** Multi-date purchase: chosen dates, in event order. */
  eventDateIds?: string[] | null;
  /** Multi-date purchase: one line per (ticket type, date). Absent for single-date orders. */
  lineAllocations?: LineAllocation[] | null;
  /** Pre-computed extras total passed from PermanentBookingPanel (addons + food) */
  addonTotal?: number;
  /** True when navigating from the permanent attraction booking panel */
  isPermanent?: boolean;
}

const mono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace';
const CHECKOUT_DRAFT_KEY = 'temba_checkout_draft';

function persistCheckoutDraft(data: CheckoutState) {
  try {
    sessionStorage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify(data));
  } catch {
    /* private mode */
  }
}

function readCheckoutDraft(): CheckoutState | null {
  try {
    const raw = sessionStorage.getItem(CHECKOUT_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.tickets && parsed?.totals && parsed?.eventId) return parsed as CheckoutState;
  } catch {
    /* ignore */
  }
  return null;
}

function RecordStartedCheckout({
  eventId,
  eventSlug,
  eventDateId,
  tickets,
  totalAmount,
}: {
  eventId: string;
  eventSlug?: string | null;
  eventDateId?: string | null;
  tickets: { [key: string]: number };
  totalAmount: number;
}) {
  const { isAuthenticated } = useAuth();
  React.useEffect(() => {
    if (!isAuthenticated) return;
    void recordCheckoutStart({
      eventId,
      eventSlug,
      eventDateId,
      tickets,
      totalAmount,
      source: 'web',
    });
  }, [isAuthenticated, eventId, eventSlug, eventDateId, tickets, totalAmount]);
  return null;
}

export default function Checkout() {
  const tx = useTx();

  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { events } = useEvents();
  const [addonSelections, setAddonSelections] = useState<AddonSelection>({});
  const [foodSelections,  setFoodSelections]  = useState<FoodSelection>({});
  const [lines, setLines] = useState<{ id: string; name: string; price: number; qty: number }[]>([]);
  const [chosenDate, setChosenDate] = useState<{ date: string; start_time: string | null } | null>(null);
  const [dateRows, setDateRows] = useState<Record<string, { date: string; start_time: string | null }>>({});
  /** Cinema: the chosen séance (hours, hall, version). */
  const [seance, setSeance] = useState<TicketSeance | null>(null);

  const locationState = location.state as CheckoutState | null;
  const state =
    locationState?.tickets && locationState?.totals && locationState?.eventId
      ? locationState
      : readCheckoutDraft();

  if (!state) return <Navigate to="/events" replace />;

  persistCheckoutDraft(state);

  // When coming from PermanentBookingPanel, extras are already selected there.
  // Seed the amount from state so the total is correct from the first render.
  const isPermanent = Boolean((state as any).isPermanent);

  const handleGuestSuccess = (orderId: string) => {
    if (seance) rememberOrderSeance(orderId, state.eventId, state.eventDateId);
    const guestPath = guestRedirectForOrder(orderId);
    navigate(guestPath || '/find-tickets');
  };

  const handleAuthenticatedSuccess = (orderId: string) => {
    if (seance) rememberOrderSeance(orderId, state.eventId, state.eventDateId);
    navigate(`/booking/confirmation/${orderId}`);
  };

  // Grand total = tickets + venue add-ons + food
  // For permanent events, seed from state.addonTotal (already chosen in the panel)
  const [addonsAmount, setAddonsAmount] = useState<number>((state as any).addonTotal ?? 0);
  const [foodAmount,   setFoodAmount]   = useState(0);

  const handleAddonChange = (next: AddonSelection, addons: import('../services/venueServiceService').VenueService[]) => {
    setAddonSelections(next);
    setAddonsAmount(computeAddonsTotal(next, addons));
  };

  const handleFoodChange = (next: FoodSelection, cats: FoodMenuCategory[]) => {
    setFoodSelections(next);
    setFoodAmount(computeFoodTotal(next, cats));
  };

  const extrasTotal = isPermanent
    ? addonsAmount               // seeded from state.addonTotal on mount
    : addonsAmount + foodAmount; // live selections on checkout page

  const event = events.find((item) => item.id === state.eventId);
  const place = displayVenue(event?.location, event?.city);
  const asideTotal = (state.totals?.total || 0) + extrasTotal;
  React.useEffect(() => {
    const ids = Object.keys(state.tickets || {});
    if (!ids.length) return;
    const singleDate = state.lineAllocations && state.lineAllocations.length ? null : state.eventDateId;
    Promise.all([
      supabase.from('ticket_types').select('id, name, price').in('id', ids),
      fetchSeancePrices(singleDate),
      fetchEffectivePrices(ids, null),
    ]).then(([{ data }, seancePrices, live]) => {
      const rows = (data || []).map((row: { id: string; name: string; price: number }) => ({
        id: row.id,
        name: row.name,
        price: priceFor(row.id, Number(row.price) || 0, live),
        qty: Number(state.tickets[row.id] || 0),
      })).filter((row) => row.qty > 0);
      // Cinema: the séance price replaces the ticket type price (same rule as the server).
      setLines(withSeancePrices(rows, seancePrices));
    });
  }, [state.eventId, state.eventDateId]);

  React.useEffect(() => {
    if (!state.eventDateId) {
      setSeance(null);
      return;
    }
    ticketSeances([{ event_date_id: state.eventDateId, event_id: state.eventId }])
      .then((map) => setSeance(map.get(state.eventDateId as string) || null))
      .catch(() => setSeance(null));
  }, [state.eventDateId, state.eventId]);

  React.useEffect(() => {
    if (!state.eventDateId) {
      setChosenDate(null);
      return;
    }
    supabase
      .from('event_dates')
      .select('date, start_time')
      .eq('id', state.eventDateId)
      .maybeSingle()
      .then(({ data }) => {
        setChosenDate(data?.date ? { date: data.date, start_time: data.start_time || null } : null);
      });
  }, [state.eventDateId]);

  const allocations = React.useMemo(() => {
    const clean = sanitizeAllocations(state.lineAllocations);
    return clean && distinctDateIds(clean).length > 1 ? clean : null;
  }, [state.lineAllocations]);
  const allocationDateIds = React.useMemo(() => {
    const ids = distinctDateIds(allocations);
    const order = (state.eventDateIds || []).filter((id) => ids.includes(id));
    return [...order, ...ids.filter((id) => !order.includes(id))];
  }, [allocations, state.eventDateIds]);

  React.useEffect(() => {
    if (!allocationDateIds.length) {
      setDateRows({});
      return;
    }
    supabase
      .from('event_dates')
      .select('id, date, start_time')
      .in('id', allocationDateIds)
      .then(({ data }) => {
        const next: Record<string, { date: string; start_time: string | null }> = {};
        for (const row of (data || []) as { id: string; date: string; start_time: string | null }[]) {
          next[row.id] = { date: row.date, start_time: row.start_time || null };
        }
        setDateRows(next);
      });
  }, [allocationDateIds.join(',')]);

  const priceById = React.useMemo(() => new Map(lines.map((line) => [line.id, line])), [lines]);
  const dateGroups = allocations
    ? allocationDateIds
      .map((id) => ({ id, rows: allocations.filter((line) => line.event_date_id === id) }))
      .sort((a, b) => (dateRows[a.id]?.date || '').localeCompare(dateRows[b.id]?.date || ''))
    : [];

  const recapDate = chosenDate?.date || event?.date;
  const recapTime = chosenDate?.start_time || event?.time;

  const summary = (
    <div className="rounded-2xl border border-line bg-white p-4">
      <div className="flex gap-3">
        {event?.image_url ? <img src={event.image_url} alt="" className="h-[90px] w-[72px] rounded-[8px] object-contain bg-[#1B1D33]" /> : null}
        <div className="min-w-0">
          <p className="font-display text-[16px] font-bold leading-snug">{event?.title || tx('Votre commande')}</p>
          {allocations ? (
            <p className="mt-1 text-[13px] text-ink-2">{tx(`${allocationDateIds.length} dates`)}</p>
          ) : (
          <p className="mt-1 text-[13px] text-ink-2">
            {recapDate ? formatCalendarDate(recapDate, { weekday: 'short', day: 'numeric', month: 'short' }, 'Africa/Ouagadougou') : ''}
            {formatEventTime(recapTime) ? ` · ${formatEventTime(recapTime)}` : ''}
          </p>
          )}
          {!allocations && seance ? (
            <p className="mt-0.5 text-[13px] font-semibold text-ink" data-testid="checkout-seance">
              {tx(`Séance ${seance.hours}`)}{seance.extras ? ` · ${seance.extras}` : ''}
            </p>
          ) : null}
          {!allocations && formatEventTime(recapTime) ? <p className="text-[12px] text-ink-3">{tx("Heure de Ouagadougou")}</p> : null}
          <p className="mt-1 text-[13px] text-ink-3">{place.label}</p>
        </div>
      </div>
      {allocations ? (
        <div className="mt-3 border-t border-line pt-1 text-[14px]">
          {dateGroups.map((group) => {
            const row = dateRows[group.id];
            const time = formatEventTime(row?.start_time);
            const groupTotal = group.rows.reduce((sum, line) => sum + (priceById.get(line.ticket_type_id)?.price || 0) * line.quantity, 0);
            return (
              <div key={group.id} className="border-b border-line py-2.5 last:border-b-0">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-semibold">
                    {row?.date ? formatCalendarDate(row.date, { weekday: 'short', day: 'numeric', month: 'short' }, 'Africa/Ouagadougou') : '…'}
                    {time ? <span className="font-normal text-ink-3"> · {time}</span> : null}
                  </p>
                  <span className="shrink-0 font-semibold tabular-nums">{formatCheckoutPrice(groupTotal, state.currency)}</span>
                </div>
                {group.rows.map((line) => {
                  const type = priceById.get(line.ticket_type_id);
                  return (
                    <p key={`${group.id}-${line.ticket_type_id}`} className="mt-0.5 flex justify-between gap-3 text-[13px] text-ink-2">
                      <span>{line.quantity} {tx("×")} {tx(type?.name || 'Billet')}</span>
                      <span className="tabular-nums">{formatCheckoutPrice((type?.price || 0) * line.quantity, state.currency)}</span>
                    </p>
                  );
                })}
              </div>
            );
          })}
          {formatEventTime(dateRows[allocationDateIds[0]]?.start_time) ? <p className="pt-1 text-[12px] text-ink-3">{tx("Heures de Ouagadougou")}</p> : null}
        </div>
      ) : (
      <div className="mt-3 space-y-1 border-t border-line pt-3 text-[14px]">
        {lines.map((line) => (
          <p key={line.id} className="flex justify-between gap-3">
            <span>{line.qty} {tx("×")} {line.name}</span>
            <span className="tabular-nums">{formatCheckoutPrice(line.price * line.qty, state.currency)}</span>
          </p>
        ))}
      </div>
      )}
      <div className="mt-3 flex items-center justify-between border-t border-line pt-3 font-display text-[20px] font-bold">
        <span>{tx("Total")}</span>
        <span className="tabular-nums">{formatCheckoutPrice(asideTotal, state.currency)}</span>
      </div>
      <Link to={state?.eventId ? eventPublicPath({ id: state.eventId, slug: state.eventSlug }) : '/events'} className="mt-3 inline-flex text-[14px] font-semibold text-brand">
        {tx("Modifier mes billets")}
      </Link>
      <p className="mt-3 flex items-start gap-2 text-[13px] text-ink-3">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        {tx("Un souci au paiement ? WhatsApp +226 74 75 08 15, 7j/7.")}
      </p>
    </div>
  );

  if (authLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center" aria-busy="true">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F5FA]">
      <RecordStartedCheckout
        eventId={state.eventId}
        eventSlug={state.eventSlug}
        eventDateId={state.eventDateId}
        tickets={state.tickets}
        totalAmount={state.totals.total}
      />
      <PageSEO title={tx("Paiement")} description="Finalisez votre achat de billets sur Temba." robots="noindex, nofollow" />
      <CheckoutChrome current={2} backTo={state?.eventId ? eventPublicPath({ id: state.eventId, slug: state.eventSlug }) : '/events'} />

      <section className="bg-[#F4F5FA]">
        <div className="mx-auto grid max-w-[1200px] grid-cols-[minmax(0,1fr)] gap-10 px-4 py-4 md:px-10 md:py-8 lg:grid-cols-[minmax(0,1fr)_400px] lg:py-10">
          <div className="min-w-0 space-y-3 md:space-y-6">
          {/* Cinema: the chosen séance stays visible on mobile (the recap below is collapsed). */}
          {!allocations && seance ? (
            <div
              className="flex min-w-0 items-start gap-3 rounded-2xl border border-line bg-white px-4 py-3 lg:hidden"
              data-testid="checkout-seance-top"
            >
              <Film className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
              <div className="min-w-0 text-[14px] leading-snug">
                <p className="font-semibold text-ink">
                  {recapDate ? tx(`Séance du ${formatCalendarDate(recapDate, { weekday: 'short', day: 'numeric', month: 'short' }, 'Africa/Ouagadougou')}`) : tx('Séance')} · {seance.hours}
                </p>
                {seance.extras ? <p className="break-words text-[13px] text-ink-2">{seance.extras}</p> : null}
              </div>
            </div>
          ) : null}
          <details className="rounded-2xl border border-line bg-white p-3.5 md:p-4 lg:hidden">
            <summary className="cursor-pointer font-semibold">{tx("Votre commande ·")} {formatCheckoutPrice(asideTotal, state.currency)}</summary>
            <div className="mt-3">{summary}</div>
          </details>
          <Link
            to={state?.eventId ? eventPublicPath({ id: state.eventId, slug: state.eventSlug }) : '/events'}
            className="hidden md:inline-flex items-center gap-1.5 text-[14px] font-medium text-ink-3 hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" />
            {tx("Retour aux billets")}
          </Link>
          <h1 className="hidden font-display text-[32px] font-bold tracking-tight md:block">{tx("Paiement")}</h1>
          <SessionExpiredBanner guestCheckout />

          {/* ── Extras section ──
               For permanent attractions: selectors were already shown in the
               booking panel — show a read-only summary if extras were chosen.
               For regular events: show the live selectors here.              */}
          {isPermanent ? (
            (state as any).addonTotal > 0 && (
              <div className="px-4 py-3 bg-brand/8 rounded-xl border border-brand/20 flex items-center justify-between">
                <p className="text-[13px] font-semibold text-brand">
                  {tx("Options & repas inclus")}
                </p>
                <p className="text-[14px] font-extrabold text-brand tabular-nums" style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}>
                  +{formatCheckoutPrice((state as any).addonTotal, state.currency)}
                </p>
              </div>
            )
          ) : (
            <>
              {/* ── Add-ons (rendered if the event's venue has services) ── */}
              <AddonSelectorWrapper
                eventId={state.eventId}
                currency={state.currency}
                value={addonSelections}
                onChange={handleAddonChange}
              />

              {/* ── Food menu (rendered if the event has a food menu) ── */}
              <FoodMenuSelectorWrapper
                eventId={state.eventId}
                currency={state.currency}
                value={foodSelections}
                onChange={handleFoodChange}
              />
            </>
          )}

          {/* ── Divider when either section has selections ── */}
          {extrasTotal > 0 && <div className="border-t border-line" />}

          {/* ── Payment form ── */}
          <CheckoutForm
            tickets={state.tickets}
            totalAmount={state.totals.total}
            addonTotal={extrasTotal}
            currency={state.currency}
            eventId={state.eventId}
            eventDateId={allocations ? null : state.eventDateId}
            lineAllocations={allocations}
            onCreateAccount={() => {
              persistCheckoutDraft(state);
              navigate('/signup', {
                state: { redirectTo: '/checkout', checkoutData: state },
              });
            }}
            onSuccess={isAuthenticated ? handleAuthenticatedSuccess : handleGuestSuccess}
          />
          </div>
          <aside className="hidden h-fit lg:sticky lg:top-6 lg:block">{summary}</aside>
        </div>
      </section>
    </div>
  );
}

// ── Thin wrapper that feeds the services list back to the parent ──────────────
import { useEffect, useRef } from 'react';
import { getServicesForEvent, type VenueService } from '../services/venueServiceService';

function AddonSelectorWrapper({
  eventId,
  currency,
  value,
  onChange,
}: {
  eventId: string;
  currency: string;
  value: AddonSelection;
  onChange: (next: AddonSelection, addons: VenueService[]) => void;
}) {
  const addonsRef = useRef<VenueService[]>([]);
  const [addons, setAddons] = useState<VenueService[]>([]);

  useEffect(() => {
    getServicesForEvent(eventId).then(data => {
      addonsRef.current = data;
      // Only show if at least one service is active (admin toggle via is_active)
      setAddons(data.filter(s => s.is_active !== false));
    });
  }, [eventId]);

  if (addons.length === 0) return null;

  return (
    <AddonSelector
      eventId={eventId}
      currency={currency}
      value={value}
      onChange={next => onChange(next, addonsRef.current)}
    />
  );
}

// ── FoodMenuSelectorWrapper ───────────────────────────────────────────────────
import { getMenuForEvent } from '../services/foodMenuService';
import { fetchEffectivePrices } from '../services/effectivePriceService';
import { priceFor } from '../utils/effectivePrice';
import { useTx } from '../context/TranslationContext';

function FoodMenuSelectorWrapper({
  eventId,
  currency,
  value,
  onChange,
}: {
  eventId:  string;
  currency: string;
  value:    FoodSelection;
  onChange: (next: FoodSelection, cats: FoodMenuCategory[]) => void;
}) {
  const catsRef = useRef<FoodMenuCategory[]>([]);
  const [cats, setCats] = useState<FoodMenuCategory[]>([]);

  useEffect(() => {
    getMenuForEvent(eventId).then(data => {
      catsRef.current = data;
      // Only show if at least one item is available (admin toggle via is_available)
      const hasAvailable = data.some(cat => cat.items.some(i => i.is_available));
      setCats(hasAvailable ? data : []);
    });
  }, [eventId]);

  if (cats.length === 0) return null;

  return (
    <FoodMenuSelector
      eventId={eventId}
      currency={currency}
      value={value}
      onChange={(next, updatedCats) => {
        catsRef.current = updatedCats;
        onChange(next, catsRef.current);
      }}
    />
  );
}
