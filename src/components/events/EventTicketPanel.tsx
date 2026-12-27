import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarBlank, Lock, Minus, Plus, WhatsappLogo } from '@phosphor-icons/react';
import PromoExtras from './PromoExtras';
import { useEventFromPrices } from '../../hooks/useEventFromPrices';
import { fromPricePromoView } from '../../utils/eventFromPrices';
import { fetchEffectivePrices } from '../../services/effectivePriceService';
import { withEffectivePrices, type EffectivePrice } from '../../utils/effectivePrice';
import type { Event, TicketType } from '../../types/event';
import { useFeeCalculation } from '../../hooks/useFeeCalculation';
import { formatCurrency, formatCalendarDate, calendarDayInZone, formatEventTime } from '../../utils/formatters';
import { addDays, isEventDayBookable, ymd } from '../../utils/eventDisplay';
import VisitDateCalendar from '../venue/VisitDateCalendar';
import { MULTI_DATE_CART, buildLineAllocations, type LineAllocation } from '../../utils/lineAllocations';
import { dropIncompatibleQty, hasDateScopedTiers, needsPerDateLists, tiersForDate } from '../../utils/perDateTiers';
import { useMetaAddToCart } from '../../hooks/useMetaAddToCart';
import { primeAddToCart } from '../../lib/metaPixel';
import SeancePicker from './SeancePicker';
import {
  firstOpenSlot,
  hasMultipleShowtimes,
  isSlotUnavailable,
  slotDay,
  upcomingSlots,
} from '../../utils/seanceSchedule';
import { useTx } from '../../context/TranslationContext';

const TZ = 'Africa/Ouagadougou';

export interface PanelDate {
  id: string;
  date: string;
  start_time: string;
  end_time: string | null;
  status?: string | null;
  capacity?: number | null;
  tickets_sold?: number | null;
}

type Mode = 'open' | 'date' | 'soon' | 'none' | 'sold' | 'ended';

/** List payloads from get-events omit ticket_types; undefined means still loading. */
export function ticketTypesPending(event: Pick<Event, 'ticket_types'>): boolean {
  return event.ticket_types === undefined;
}

function paid(ticket: TicketType) {
  return Number(ticket.price) > 0;
}

function configured(ticket: TicketType) {
  return Number(ticket.quantity) > 0;
}

function onSale(ticket: TicketType) {
  return ticket.sales_enabled === true && paid(ticket) && configured(ticket) && Number(ticket.available) > 0 && ticket.is_paused !== true;
}

/** Quantity 1 of the first cheapest on-sale tier, or {} when sales are off or nothing can be sold. */
export function preselectedTicketQty(types: TicketType[], mode: Mode): Record<string, number> {
  if (mode !== 'open' && mode !== 'date') return {};
  const open = types.filter((ticket) => {
    if (!onSale(ticket)) return false;
    if (ticket.is_active === false || ticket.on_sale === false) return false;
    const status = (ticket.status || '').toUpperCase();
    if (status === 'SOLD_OUT' || status === 'PAUSED') return false;
    return true;
  });
  if (!open.length) return {};
  const min = Math.min(...open.map((ticket) => Number(ticket.price)));
  const first = open.find((ticket) => Number(ticket.price) === min);
  return first ? { [first.id]: 1 } : {};
}

/**
 * When every date-scoped tier in the selection belongs to the same date, that date.
 * Used as a last guard so a single-date order never carries another day's event_date_id.
 */
export function tierScopedDateId(
  selections: Array<{ ticket_type_id: string }>,
  types: Array<{ id: string; event_date_id?: string | null }>,
): string | null {
  const ids = new Set<string>();
  for (const item of selections) {
    const tier = types.find((ticket) => ticket.id === item.ticket_type_id);
    if (tier?.event_date_id) ids.add(tier.event_date_id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

function dateIso(row: PanelDate) {
  return slotDay(row);
}

function finalPanelDate(dates: PanelDate[]): PanelDate | null {
  if (!dates.length) return null;
  return [...dates].sort((a, b) => dateIso(a).localeCompare(dateIso(b))).at(-1) ?? null;
}

export function ticketMode(event: Event, dates: PanelDate[], now: Date | string = new Date()): Mode {
  const types = event.ticket_types ?? [];
  if (!event.is_permanent && String(event.status || '').toUpperCase() === 'COMPLETED') return 'ended';
  const last = finalPanelDate(dates);
  const lastDay = last ? dateIso(last) : ymd(event.date);
  const startTime = last?.start_time || event.time;
  const endTime = last?.end_time;
  // Sales close at 04:00 local the morning after the final day (the event moves to past at 10:00).
  if (!event.is_permanent && lastDay && !isEventDayBookable(lastDay, now, event.timezone)) return 'ended';
  if (event.is_permanent) {
    if (types.some(onSale)) return 'date';
    if (types.some(paid)) return 'soon';
    return 'none';
  }
  const selling = types.filter(onSale);
  if (selling.length > 0) return 'open';
  const priced = types.filter(paid);
  const fullySold = priced.length > 0 && priced.every((ticket) => configured(ticket) && ticket.sales_enabled === true && Number(ticket.available) <= 0);
  if (fullySold) return 'sold';
  if (priced.length > 0) return 'soon';
  return 'none';
}


export function isDateUnavailable(row: PanelDate, now: Date | string = new Date()) {
  return isSlotUnavailable(row, now);
}

function firstUpcomingDate(dates: PanelDate[], now: Date | string) {
  return firstOpenSlot(dates, now);
}

function showNote(text?: string | null) {
  const value = (text || '').trim();
  if (!value) return '';
  if (/[àâäéèêëïîôùûüç]/i.test(value) || /billet|entrée|acces|accès|inclus|soirée|place|visite/i.test(value)) return value;
  return '';
}

function shortDay(iso: string, today: string) {
  if (iso === today) return 'Auj.';
  return formatCalendarDate(iso, { weekday: 'short', day: 'numeric' }, TZ).replace('.', '');
}

export default function EventTicketPanel({
  event,
  dates,
}: {
  event: Event;
  dates: PanelDate[];
}) {
  const tx = useTx();
  const navigate = useNavigate();
  const today = calendarDayInZone(event.timezone || TZ);
  const now = new Date();
  const nowMs = now.getTime();
  const mode = ticketMode(event, dates, now);
  const rawTypes = event.ticket_types;
  // Fresh server prices for this page (presale tiers). Empty before the DB migration.
  const [livePrices, setLivePrices] = useState<Map<string, EffectivePrice>>(new Map());
  const typeIds = useMemo(() => (rawTypes ?? []).map((ticket) => ticket.id).join(','), [rawTypes]);
  useEffect(() => {
    let cancelled = false;
    if (!typeIds) return undefined;
    fetchEffectivePrices(typeIds.split(','), null).then((map) => {
      if (!cancelled) setLivePrices(map);
    });
    return () => { cancelled = true; };
  }, [typeIds]);
  const types = useMemo(() => withEffectivePrices(rawTypes ?? [], livePrices), [rawTypes, livePrices]);
  const [qty, setQty] = useState<Record<string, number>>({});
  /** Several dates + date-scoped tiers: quantities chosen for each date separately. */
  const [dateQty, setDateQty] = useState<Record<string, Record<string, number>>>({});
  const [day, setDay] = useState(today);
  const [dateId, setDateId] = useState<string | null>(null);
  /** Multi-date events: chosen date ids. null = nothing touched yet (first upcoming date). */
  const [pickedIds, setPickedIds] = useState<string[] | null>(null);
  const [activeDay, setActiveDay] = useState('');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const week = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(today, index)), [today]);
  const visibleDates = useMemo(() => upcomingSlots(dates, new Date(nowMs), event.timezone), [dates, nowMs]);
  const showSchedule = visibleDates.length > 1 && (mode === 'open' || mode === 'soon' || mode === 'none' || mode === 'sold');
  const grouped = useMemo(() => hasMultipleShowtimes(visibleDates), [visibleDates]);
  const scheduleReadOnly = mode !== 'open';
  const defaultDate = useMemo(() => firstUpcomingDate(visibleDates, new Date(nowMs)), [visibleDates, nowMs]);
  const multiPick = showSchedule && mode === 'open' && MULTI_DATE_CART;
  const selectedIds = useMemo(() => {
    if (!multiPick) return [] as string[];
    const clock = new Date(nowMs);
    const base = pickedIds ?? (defaultDate && !isDateUnavailable(defaultDate, clock) ? [defaultDate.id] : []);
    // Keep the event's date order whatever order the chips were tapped in.
    return visibleDates.filter((row) => base.includes(row.id) && !isDateUnavailable(row, clock)).map((row) => row.id);
  }, [multiPick, pickedIds, defaultDate, visibleDates, nowMs]);
  const selectedDateId = multiPick
    ? (selectedIds.length === 1 ? selectedIds[0] : null)
    : dateId || (showSchedule && mode === 'open' ? defaultDate?.id ?? null : null);
  const nDates = multiPick ? selectedIds.length : 1;
  const noDate = showSchedule && mode === 'open' && (multiPick ? selectedIds.length === 0 : !selectedDateId);
  const pickerSelectedIds = multiPick ? selectedIds : selectedDateId ? [selectedDateId] : [];
  const scheduleDay = activeDay || (defaultDate ? dateIso(defaultDate) : visibleDates[0] ? dateIso(visibleDates[0]) : '');
  const slotWord = grouped ? 'séance' : 'date';

  // Per-date tiers: a tier with event_date_id is only sold on that date (NULL = every date).
  const activeDateIds = multiPick ? selectedIds : selectedDateId ? [selectedDateId] : [];
  const perDateLists = multiPick && mode === 'open' && needsPerDateLists(types, selectedIds);
  // Multi-day event whose earlier date(s) are past: only one upcoming date is left,
  // so the date picker is hidden. That remaining date is the one being sold — not dates[0],
  // which is the first (past) date of the event.
  const soleUpcomingDate = !showSchedule && mode === 'open' && dates.length > 1 && visibleDates.length === 1
    ? visibleDates[0]
    : null;
  const dateTiers = useMemo(() => {
    // Only one upcoming date left: hide tiers tied to the past date(s); keep global tiers (NULL).
    if (soleUpcomingDate) return tiersForDate(types, soleUpcomingDate.id);
    if (!(showSchedule && mode === 'open')) return types;
    if (perDateLists) return types;
    if (activeDateIds.length === 1) return tiersForDate(types, activeDateIds[0]);
    // Several dates, no date-scoped tier: unchanged. No date yet: hide date-scoped tiers.
    return activeDateIds.length === 0 ? types.filter((ticket) => !ticket.event_date_id) : types;
  }, [types, showSchedule, mode, perDateLists, soleUpcomingDate?.id, activeDateIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const priceOf = (ticketId: string) => Number(types.find((ticket) => ticket.id === ticketId)?.price || 0);
  const selections = useMemo(
    () => Object.entries(qty)
      .filter(([ticket_type_id, quantity]) => quantity > 0 && dateTiers.some((ticket) => ticket.id === ticket_type_id))
      .map(([ticket_type_id, quantity]) => ({
        ticket_type_id,
        quantity,
        price: Number(types.find((ticket) => ticket.id === ticket_type_id)?.price || 0),
      })),
    [qty, types, dateTiers],
  );
  const dateFactor = Math.max(1, nDates);
  /** Per-date lists: one line per (date, tier) with its own quantity. */
  const perDateLines = useMemo(() => {
    if (!perDateLists) return [] as LineAllocation[];
    const lines: LineAllocation[] = [];
    for (const dateId of selectedIds) {
      for (const ticket of tiersForDate(types, dateId)) {
        const quantity = dateQty[dateId]?.[ticket.id] || 0;
        if (quantity > 0) lines.push({ ticket_type_id: ticket.id, event_date_id: dateId, quantity });
      }
    }
    return lines;
  }, [perDateLists, selectedIds, types, dateQty]);
  // Fees and totals are for every chosen date (same quantities per date).
  const orderSelections = useMemo(
    () => {
      if (perDateLists) {
        const totals: Record<string, number> = {};
        for (const line of perDateLines) totals[line.ticket_type_id] = (totals[line.ticket_type_id] || 0) + line.quantity;
        return Object.entries(totals).map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity, price: priceOf(ticket_type_id) }));
      }
      return selections.map((item) => ({ ...item, quantity: item.quantity * dateFactor }));
    },
    [selections, dateFactor, perDateLists, perDateLines, types], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { fees } = useFeeCalculation(event.id, orderSelections);
  const subtotal = orderSelections.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const total = subtotal + (fees.total_buyer_fees || 0);
  /** Tickets in the whole order. */
  const perDateTotal = perDateLines.reduce((sum, line) => sum + line.quantity, 0);
  /** Tickets per date. */
  const count = perDateLists ? perDateTotal : selections.reduce((sum, item) => sum + item.quantity, 0);
  const orderCount = perDateLists ? perDateTotal : count * dateFactor;
  const multiLine = multiPick && nDates > 1 && count > 0 && !perDateLists;
  // Stock is per ticket type for all dates together.
  const shortStock = perDateLists
    ? orderSelections.some((item) => {
        const ticket = types.find((row) => row.id === item.ticket_type_id);
        return ticket ? item.quantity > Number(ticket.available) : false;
      })
    : multiPick && selections.some((item) => {
        const ticket = types.find((row) => row.id === item.ticket_type_id);
        return ticket ? item.quantity * dateFactor > Number(ticket.available) : false;
      });
  const ignoreCart = useMetaAddToCart(event.id, qty, (id) => Number(types.find((ticket) => ticket.id === id)?.price || 0), event.currency, dateFactor);
  // One ticket of the cheapest on-sale tier, once. Does not count as an AddToCart (only real +/- taps do).
  const didPreselect = useRef(false);
  // EventDetails loads event_dates right after ticket_types. While dates are still empty
  // on an event that has date-scoped tiers, wait before pre-selecting so the first date wins.
  const waitingForDates = mode === 'open' && types.some((ticket) => !!ticket.event_date_id)
    && (visibleDates.length === 0 || (showSchedule && activeDateIds.length === 0));
  useEffect(() => {
    if (didPreselect.current) return;
    if (waitingForDates) return;
    const next = preselectedTicketQty(perDateLists ? [] : dateTiers, mode);
    const ticketId = Object.keys(next)[0];
    if (!ticketId) return;
    didPreselect.current = true;
    primeAddToCart(event.id, ticketId, next[ticketId]);
    ignoreCart(next);
    setQty((prev) => (Object.values(prev).some((quantity) => quantity > 0) ? prev : { ...prev, ...next }));
  }, [types, dateTiers, perDateLists, waitingForDates, mode, event.id, ignoreCart]);

  // Switching dates: drop quantities of tiers not sold on the newly selected date(s),
  // and when nothing is left, pre-select that date's default tier.
  const dateKey = `${perDateLists ? 'per-date' : 'shared'}:${activeDateIds.join(',')}`;
  const prevDateKey = useRef<string | null>(null);
  const prevSelectedIds = useRef<string[]>([]);
  useEffect(() => {
    if (!(showSchedule && mode === 'open')) return;
    if (prevDateKey.current === null) {
      prevDateKey.current = dateKey;
      prevSelectedIds.current = activeDateIds;
      return;
    }
    if (prevDateKey.current === dateKey) return;
    const wasPerDate = prevDateKey.current.startsWith('per-date');
    const previousIds = prevSelectedIds.current;
    prevDateKey.current = dateKey;
    prevSelectedIds.current = activeDateIds;
    didPreselect.current = true;
    if (perDateLists) {
      setDateQty((prev) => {
        const next: Record<string, Record<string, number>> = {};
        for (const id of selectedIds) {
          if (prev[id]) { next[id] = prev[id]; continue; }
          if (!wasPerDate && previousIds.includes(id)) {
            // Carry over what was chosen while a single date was selected.
            const carried = Object.fromEntries(Object.entries(qty).filter(([tid, q]) => q > 0 && tiersForDate(types, id).some((t) => t.id === tid)));
            next[id] = Object.keys(carried).length ? carried : preselectedTicketQty(tiersForDate(types, id), mode);
          } else {
            next[id] = preselectedTicketQty(tiersForDate(types, id), mode);
          }
        }
        return next;
      });
      return;
    }
    let base = qty;
    if (wasPerDate && activeDateIds.length === 1) base = dateQty[activeDateIds[0]] ?? {};
    let cleaned = dropIncompatibleQty(base, types, activeDateIds);
    if (!Object.values(cleaned).some((q) => q > 0) && activeDateIds.length > 0) {
      cleaned = { ...cleaned, ...preselectedTicketQty(dateTiers, mode) };
    }
    if (cleaned !== qty) setQty(cleaned);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateKey, showSchedule, mode]);

  const openTiers = dateTiers.filter(onSale);
  const minOpen = openTiers.length ? Math.min(...openTiers.map((ticket) => Number(ticket.price))) : 0;
  // Live promo on the cheapest ticket on sale (same source as the listing cards and the mobile app).
  const fromPrices = useEventFromPrices();
  const cheapestOpen = openTiers.find((ticket) => Number(ticket.price) === minOpen && ticket.promo);
  const barPromo = (mode === 'open' || mode === 'date') && minOpen > 0
    ? (cheapestOpen?.promo ?? (() => {
        const row = fromPrices.get(event.id);
        return row && row.from_price === minOpen ? fromPricePromoView(row) : null;
      })())
    : null;

  const pickDay = (iso: string) => {
    setDay(iso);
    setDateId(dates.find((row) => row.date.split('T')[0] === iso)?.id ?? null);
  };

  const toggleDate = (id: string) => {
    const row = visibleDates.find((item) => item.id === id);
    if (row) setActiveDay(dateIso(row));
    if (multiPick) {
      setPickedIds(() => (selectedIds.includes(id) ? selectedIds.filter((value) => value !== id) : [...selectedIds, id]));
      return;
    }
    setDateId(id);
  };

  /** Per-date tiers: a day whose tickets all go to 0 is unselected, so its tickets disappear. */
  const scopedTiers = hasDateScopedTiers(types);
  const unselectDate = (id: string) => {
    if (!multiPick) return;
    setPickedIds(() => selectedIds.filter((value) => value !== id));
    setDateQty((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };
  const dayTotal = (rows: Record<string, number> | undefined, dateId: string) =>
    tiersForDate(types, dateId).reduce((sum, ticket) => sum + (rows?.[ticket.id] || 0), 0);

  const change = (ticket: TicketType, delta: number, forDateId?: string) => {
    // max_per_order applies to each date line; stock is shared by all chosen dates.
    // Same fallback as before when `available` is missing; with several dates the
    // stock is split across them (shortStock below blocks an order that doesn't fit).
    const available = Number(ticket.available) || ticket.max_per_order || 10;
    if (forDateId) {
      const cap = Math.max(1, Math.min(ticket.max_per_order || 10, available));
      setDateQty((prev) => {
        const current = prev[forDateId] || {};
        const next = Math.min(cap, Math.max(0, (current[ticket.id] || 0) + delta));
        const rows = { ...current, [ticket.id]: next };
        if (delta < 0 && scopedTiers && dayTotal(rows, forDateId) === 0) {
          queueMicrotask(() => unselectDate(forDateId));
        }
        return { ...prev, [forDateId]: rows };
      });
      return;
    }
    const stockCap = multiPick && dateFactor > 1 ? Math.floor(available / dateFactor) : available;
    const cap = Math.max(1, Math.min(ticket.max_per_order || 10, stockCap));
    setQty((prev) => {
      const next = Math.min(cap, Math.max(0, (prev[ticket.id] || 0) + delta));
      const rows = { ...prev, [ticket.id]: next };
      if (delta < 0 && scopedTiers && multiPick && selectedIds.length === 1 && dayTotal(rows, selectedIds[0]) === 0) {
        queueMicrotask(() => unselectDate(selectedIds[0]));
      }
      return rows;
    });
  };

  const buy = () => {
    if (count === 0) return;
    if (noDate || shortStock) return;
    if (perDateLists) {
      navigate('/checkout', {
        state: {
          tickets: Object.fromEntries(orderSelections.map((item) => [item.ticket_type_id, item.quantity])),
          totals: { subtotal, processingFee: 0, total },
          currency: event.currency,
          eventId: event.id,
          eventDateId: null,
          eventDateIds: selectedIds,
          lineAllocations: perDateLines,
        },
      });
      return;
    }
    if (multiPick && selectedIds.length > 1) {
      const perDate = Object.fromEntries(selections.map((item) => [item.ticket_type_id, item.quantity]));
      const lineAllocations = buildLineAllocations(perDate, selectedIds);
      navigate('/checkout', {
        state: {
          tickets: Object.fromEntries(orderSelections.map((item) => [item.ticket_type_id, item.quantity])),
          totals: { subtotal, processingFee: 0, total },
          currency: event.currency,
          eventId: event.id,
          eventDateId: null,
          eventDateIds: selectedIds,
          lineAllocations,
        },
      });
      return;
    }
    const chosen = mode === 'date'
      ? dates.find((row) => dateIso(row) === day)
      : dates.find((row) => row.id === selectedDateId) || soleUpcomingDate || dates[0];
    navigate('/checkout', {
      state: {
        tickets: Object.fromEntries(selections.map((item) => [item.ticket_type_id, item.quantity])),
        totals: { subtotal, processingFee: 0, total },
        currency: event.currency,
        eventId: event.id,
        eventDateId: (mode === 'date'
          ? dateId || chosen?.id
          : tierScopedDateId(selections, types) || selectedDateId || soleUpcomingDate?.id || chosen?.id) || null,
        ...(mode === 'date' ? { isPermanent: true, visitDate: day, addonTotal: 0 } : {}),
      },
    });
  };

  const share = () => {
    const url = window.location.href;
    window.open(`https://wa.me/?text=${encodeURIComponent(`${event.title} ${url}`)}`, '_blank', 'noopener,noreferrer');
  };

  const dateChip = mode === 'date'
    ? formatCalendarDate(day, { weekday: 'short', day: 'numeric', month: 'short' }, TZ)
    : (soleUpcomingDate || dates[0])
      ? formatCalendarDate((soleUpcomingDate || dates[0])!.date, { weekday: 'short', day: 'numeric', month: 'short' }, TZ)
      : '';

  const cartLine = `${count} billet${count > 1 ? 's' : ''} × ${nDates} ${slotWord}${nDates > 1 ? 's' : ''} = ${orderCount} billets`;
  const ticketsLoading = ticketTypesPending(event);

  if (ticketsLoading) {
    return (
      <>
        <div className="rounded-[20px] border border-line bg-white p-5 max-md:p-4 text-ink shadow-[0_24px_50px_-28px_rgba(3,6,30,0.45)]">
          <div className="h-6 w-28 animate-pulse rounded bg-surf" />
          <div className="mt-4 space-y-3">
            <div className="h-16 animate-pulse rounded-xl bg-surf" />
            <div className="h-16 animate-pulse rounded-xl bg-surf" />
          </div>
          <div className="mt-4 h-12 animate-pulse rounded-[10px] bg-surf" />
        </div>
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:hidden">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] text-ink-3">{tx("Chargement des billets…")}</p>
              <div className="mt-1 h-4 w-24 animate-pulse rounded-full bg-surf" />
            </div>
            <div className="h-11 w-28 animate-pulse rounded-[10px] bg-surf" />
          </div>
        </div>
      </>
    );
  }

  const PanelCard = () => (
    <div className="rounded-[20px] border border-line bg-white p-5 max-md:p-4 text-ink shadow-[0_24px_50px_-28px_rgba(3,6,30,0.45)]">
      <div className="flex items-start justify-between gap-3">
        <p className="font-display text-[20px] font-bold tracking-[-0.02em]">
          {tx(mode === 'date' ? 'Réserver une visite' : mode === 'soon' ? 'Vente pas encore ouverte' : mode === 'none' ? 'Prix bientôt disponible' : mode === 'sold' ? 'Complet' : mode === 'ended' ? 'Événement terminé' : 'Billets')}
        </p>
        {dateChip && mode !== 'ended' && !showSchedule && (
          <span className="inline-flex items-center gap-1 rounded-full bg-surf px-2.5 py-1 text-[12px] font-semibold text-ink-2">
            <CalendarBlank size={14} /> {dateChip}
          </span>
        )}
      </div>

      {mode === 'date' && (
        <div className="mt-4">
          <div className="grid grid-cols-7 gap-1">
            {week.map((iso) => (
              <button key={iso} type="button" onClick={() => pickDay(iso)} className={`rounded-[10px] px-1 py-2 text-center text-[12px] font-semibold ${day === iso ? 'bg-ink text-white' : 'bg-surf text-ink'}`}>
                {tx(shortDay(iso, today))}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setCalendarOpen((open) => !open)} className="mt-2 text-[13px] font-semibold text-brand">{tx("Autre date")}</button>
          {calendarOpen && (
            <div className="mt-2">
              <VisitDateCalendar
                eventId={event.id}
                selectedDate={day}
                ticketTypes={types}
                onSelectDate={(iso, visit) => {
                  setDay(iso);
                  setDateId(visit.event_date_id || null);
                  setCalendarOpen(false);
                }}
              />
            </div>
          )}
        </div>
      )}

      {showSchedule && (
        <SeancePicker
          dates={visibleDates}
          now={now}
          today={today}
          selectedIds={pickerSelectedIds}
          activeDay={scheduleDay}
          onActiveDay={setActiveDay}
          onToggle={toggleDate}
          multi={multiPick}
          readOnly={scheduleReadOnly}
          grouped={grouped}
          hideChosenList={hasDateScopedTiers(types)}
          heading={tx(
            scheduleReadOnly
              ? (grouped ? 'Séances prévues' : 'Dates & horaires')
              : grouped
                ? (multiPick ? 'Choisissez vos séances' : 'Choisissez une séance')
                : (multiPick ? 'Choisissez vos dates' : 'Choisissez une date')
          )}
          readOnlyNote={tx(
            mode === 'sold'
              ? 'Horaires à titre indicatif. Tous les billets en vente ont été pris.'
              : mode === 'none'
                ? 'Horaires à titre indicatif. Les tarifs seront publiés bientôt.'
                : 'Horaires à titre indicatif. La billetterie n’est pas encore ouverte.'
          )}
        />
      )}

      {mode === 'soon' && (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-3">{tx("L’organisateur n’a pas encore ouvert la billetterie. Les tarifs annoncés :")}</p>
      )}
      {mode === 'none' && (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-3">{tx("L’organisateur n’a pas encore publié les tarifs de cet événement.")}</p>
      )}
      {mode === 'ended' && (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-3">{tx(`Cet événement a eu lieu le ${formatCalendarDate(dates.at(-1)?.date || event.date, { day: 'numeric', month: 'long', year: 'numeric' }, TZ)}. La vente est fermée.`)}</p>
      )}
      {mode === 'sold' && (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-3">{tx("Tous les billets en vente ont été pris.")}</p>
      )}

      {perDateLists && (
        <div className="mt-4 space-y-5">
          {selectedIds.map((dateId) => {
            const row = visibleDates.find((item) => item.id === dateId);
            const label = row ? formatCalendarDate(dateIso(row), { weekday: 'short', day: 'numeric', month: 'short' }, TZ) : '';
            const rows = tiersForDate(types, dateId).filter(onSale);
            return (
              <div key={dateId}>
                <p className="text-[13px] font-semibold text-ink-2">{label}</p>
                <div className="mt-2 space-y-3">
                  {rows.length === 0 && (
                    <p className="text-[13px] text-ink-3">{tx(`Aucun billet en vente pour cette ${slotWord}.`)}</p>
                  )}
                  {rows.map((ticket) => {
                    const note = showNote(ticket.description);
                    const current = dateQty[dateId]?.[ticket.id] || 0;
                    return (
                      <div key={`${dateId}-${ticket.id}`} className="flex items-center justify-between gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0">
                        <div className="min-w-0">
                          <p className="text-[15px] font-semibold">{ticket.name}</p>
                          <p className="text-[12.5px] text-ink-3 max-md:hidden">{tx(`${ticket.max_per_order || 10} billets max par ${slotWord}`)}</p>
                          {note && <p className="mt-0.5 text-[12.5px] text-ink-3">{note}</p>}
                          <p className="mt-1 text-[14px] font-semibold">{formatCurrency(Number(ticket.price), event.currency)}</p>
                          {ticket.promo ? <PromoExtras promo={ticket.promo} currency={event.currency} className="mt-0.5" /> : null}
                        </div>
                        <div className="flex h-10 items-center rounded-[12px] border border-line">
                          <button type="button" aria-label={tx(`Retirer ${ticket.name} ${label}`)} onClick={() => change(ticket, -1, dateId)} className="grid h-10 w-9 place-items-center"><Minus size={14} /></button>
                          <span className="w-6 text-center text-[14px] font-semibold tabular-nums">{current}</span>
                          <button type="button" aria-label={tx(`Ajouter ${ticket.name} ${label}`)} onClick={() => change(ticket, 1, dateId)} className="grid h-10 w-9 place-items-center"><Plus size={14} /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!perDateLists && (mode === 'open' || mode === 'date') && (
        <div className="mt-4 space-y-3">
          {(mode === 'date' ? types.filter((ticket) => paid(ticket) && ticket.sales_enabled !== false) : openTiers).map((ticket) => {
            const note = showNote(ticket.description);
            const current = qty[ticket.id] || 0;
            return (
              <div key={ticket.id} className="flex items-center justify-between gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0">
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold">{ticket.name}</p>
                  <p className="text-[12.5px] text-ink-3 max-md:hidden">{tx(`${ticket.max_per_order || 10} billets max ${multiPick && nDates > 1 ? `par ${slotWord}` : 'par commande'}`)}</p>
                  {note && <p className="mt-0.5 text-[12.5px] text-ink-3">{note}</p>}
                  <p className="mt-1 text-[14px] font-semibold">{formatCurrency(Number(ticket.price), event.currency)}</p>
                  {ticket.promo ? <PromoExtras promo={ticket.promo} currency={event.currency} className="mt-0.5" /> : null}
                </div>
                <div className="flex h-10 items-center rounded-[12px] border border-line">
                  <button type="button" aria-label={tx("Retirer")} onClick={() => change(ticket, -1)} className="grid h-10 w-9 place-items-center"><Minus size={14} /></button>
                  <span className="w-6 text-center text-[14px] font-semibold tabular-nums">{current}</span>
                  <button type="button" aria-label={tx("Ajouter")} onClick={() => change(ticket, 1)} className="grid h-10 w-9 place-items-center"><Plus size={14} /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {mode === 'soon' && (
        <div className="mt-3 space-y-2">
          {types.filter(paid).map((ticket) => (
            <div key={ticket.id} className="flex items-center justify-between gap-3 border-t border-line py-2">
              <div>
                <p className="text-[15px] font-semibold">{ticket.name}</p>
                <p className="text-[12.5px] text-ink-3">{tx("Pas encore en vente")}</p>
              </div>
              <p className="text-[14px] font-semibold">{formatCurrency(Number(ticket.price), event.currency)}</p>
            </div>
          ))}
        </div>
      )}

      {mode === 'none' && types.some((ticket) => ticket.name) && (
        <div className="mt-3 space-y-2">
          {types.filter((ticket) => ticket.name).map((ticket) => (
            <p key={ticket.id} className="border-t border-line py-2 text-[15px] font-semibold">{ticket.name}</p>
          ))}
        </div>
      )}

      {(mode === 'open' || mode === 'date') && count > 0 && (
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3 text-[15px]">
          <span>{tx(multiLine ? cartLine : `${count} billet${count > 1 ? 's' : ''}`)}</span>
          <b className="shrink-0 tabular-nums">{formatCurrency(total, event.currency)}</b>
        </div>
      )}
      {shortStock && count > 0 && (
        <p className="mt-2 text-[12.5px] font-medium text-brand">{tx(`Il ne reste pas assez de billets pour toutes ces ${slotWord}s. Retirez une ${slotWord} ou un billet.`)}</p>
      )}

      {mode === 'open' || mode === 'date' ? (
        <button type="button" disabled={count === 0 || noDate || shortStock} onClick={buy} className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-brand text-[15px] font-semibold text-white disabled:bg-surf disabled:text-ink-3">
          {count === 0 ? tx('Choisissez vos billets') : noDate ? tx(grouped ? 'Choisissez une séance' : 'Choisissez une date') : <>{tx(`Acheter ${orderCount} billet${orderCount > 1 ? 's' : ''}`)} <ArrowRight size={16} /></>}
        </button>
      ) : mode === 'soon' || mode === 'none' ? (
        <>
          <button type="button" disabled className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-surf text-[15px] font-semibold text-ink-3">
            <Lock size={16} /> {tx(mode === 'none' ? 'Prix bientôt disponible' : 'Vente pas encore ouverte')}
          </button>
          <button type="button" onClick={share} className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-[10px] border border-line text-[15px] font-semibold">
            <WhatsappLogo size={18} /> {tx("Partager l’événement")}
          </button>
          <p className="mt-3 text-[12.5px] leading-relaxed text-ink-3">{tx("Cette page affichera les billets dès l’ouverture de la vente.")}</p>
        </>
      ) : (
        <a href="/events" className="mt-4 flex h-12 w-full items-center justify-center rounded-[10px] bg-ink text-[15px] font-semibold text-white">
          {tx(mode === 'sold' ? 'Voir d’autres événements' : 'Voir les prochains événements')}
        </a>
      )}

      {mode === 'ended' && (
        <p className="mt-3 text-[12.5px] leading-relaxed text-ink-3">{tx("Vous aviez un billet ? Il reste dans « Mes billets », onglet Passés.")}</p>
      )}

      <p className="mt-4 text-[12px] text-ink-4">{tx("Billets › Coordonnées › Paiement › Billets reçus")}</p>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{tx("Orange Money, Moov Money ou carte. Votre billet QR arrive sur votre téléphone.")}</p>
    </div>
  );

  const barLabel = count > 0
    ? (multiLine ? cartLine : `${count} billet${count > 1 ? 's' : ''}`)
    : mode === 'open'
      ? tx(`${openTiers.length} tarif${openTiers.length > 1 ? 's' : ''}`)
      : mode === 'date'
        ? 'Ouvert tous les jours'
        : mode === 'sold'
          ? 'Complet'
          : mode === 'ended'
            ? 'Événement terminé'
            : 'Vente pas encore ouverte';
  const barPrice = count > 0
    ? formatCurrency(total, event.currency)
    : mode === 'open' || mode === 'date'
      ? (minOpen > 0 ? `Dès ${formatCurrency(minOpen, event.currency)}` : 'Prix bientôt disponible')
      : mode === 'soon'
        ? (types.some(paid) ? `Dès ${formatCurrency(Math.min(...types.filter(paid).map((ticket) => Number(ticket.price))), event.currency)}` : 'Prix bientôt disponible')
        : 'Prix bientôt disponible';

  return (
    <>
      <PanelCard />
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-white px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:hidden">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] text-ink-3">{tx(barLabel)}</p>
            <p className="truncate text-[15px] font-semibold">{tx(barPrice)}</p>
            {count === 0 && barPromo ? <PromoExtras promo={barPromo} currency={event.currency} compact className="mt-0.5" /> : null}
          </div>
          {mode === 'open' || mode === 'date' ? (
            count > 0 && !noDate && !shortStock ? (
              <button type="button" onClick={buy} className="inline-flex h-11 items-center rounded-[10px] bg-brand px-4 text-[14px] font-semibold text-white">{tx("Acheter")} <ArrowRight size={15} /></button>
            ) : (
              <button type="button" onClick={() => setSheet(true)} className="inline-flex h-11 items-center rounded-[10px] bg-brand px-4 text-[14px] font-semibold text-white">
                {tx(mode === 'date' ? 'Choisir ma date' : 'Choisir mes billets')}
              </button>
            )
          ) : mode === 'soon' || mode === 'none' ? (
            <button type="button" onClick={share} className="inline-flex h-11 items-center gap-1.5 rounded-[10px] border border-line px-4 text-[14px] font-semibold"><WhatsappLogo size={16} /> {tx("Partager")}</button>
          ) : (
            <a href="/events" className="inline-flex h-11 items-center rounded-[10px] bg-ink px-4 text-[14px] font-semibold text-white">{tx(mode === 'sold' ? 'Autres événements' : 'Voir l’agenda')}</a>
          )}
        </div>
      </div>
      {sheet && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button type="button" aria-label={tx("Fermer")} className="absolute inset-0 bg-ink/40" onClick={() => setSheet(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[86vh] overflow-y-auto rounded-t-[20px] bg-white p-3 pb-6">
            <PanelCard />
          </div>
        </div>
      )}
    </>
  );
}

export function heroPriceLine(event: Event, mode: Mode) {
  if (ticketTypesPending(event)) return '';
  const types = event.ticket_types ?? [];
  const prices = types.map((ticket) => Number(ticket.price)).filter((price) => price > 0);
  if (!prices.length || mode === 'none') return 'Prix bientôt disponible';
  const line = `Dès ${formatCurrency(Math.min(...prices), event.currency || 'XOF')}`;
  if (mode === 'soon') return `${line} · vente pas encore ouverte`;
  return line;
}

export function hoursLine(dates: PanelDate[]) {
  const row = dates.find((item) => item.start_time);
  if (!row) return 'Ouvert tous les jours';
  const end = formatEventTime(row.end_time);
  const start = formatEventTime(row.start_time);
  return end ? `Tous les jours ${start} → ${end}` : `Tous les jours ${start}`;
}
