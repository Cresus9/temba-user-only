import { useEffect, useRef, useState } from 'react';
import type { Event } from '../types/event';
import { supabase } from '../lib/supabase-client';
import { calendarDayInZone } from '../utils/formatters';
import {
  addDays,
  categoryKind,
  isScheduleEventDate,
  isPastSpan,
  spanFor,
  spanFromDateRows,
  type CategoryKind,
  type ScheduleDateRow,
  type ScheduleSpan,
} from '../utils/eventDisplay';

type DateRow = ScheduleDateRow & { event_id: string };

async function loadDateRows(ids: string[]): Promise<DateRow[]> {
  if (!ids.length) return [];
  const full = await supabase.from('event_dates').select('event_id, date, status, start_time, end_time').in('event_id', ids);
  if (!full.error) return (full.data ?? []) as DateRow[];
  const basic = await supabase.from('event_dates').select('event_id, date, status').in('event_id', ids);
  return (basic.data ?? []) as DateRow[];
}

function groupActiveRows(rows: DateRow[]): Map<string, ScheduleDateRow[]> {
  const byEvent = new Map<string, ScheduleDateRow[]>();
  rows.forEach((row) => {
    // COMPLETED days still count toward the span (final day) until the 10:00 past cutoff.
    if (!isScheduleEventDate(row.status)) return;
    const day = String(row.date || '').split('T')[0];
    if (!day) return;
    const list = byEvent.get(row.event_id) ?? [];
    list.push(row);
    byEvent.set(row.event_id, list);
  });
  return byEvent;
}

export function useEventSchedule(events: Event[]) {
  const [spans, setSpans] = useState<Map<string, ScheduleSpan>>(new Map());
  const [kinds, setKinds] = useState<Map<string, CategoryKind>>(new Map());
  // Every event linked to a concert category, even when another category gives its label.
  const [concertIds, setConcertIds] = useState<Set<string>>(new Set());
  const [permanent, setPermanent] = useState<Event[]>([]);
  const [running, setRunning] = useState<Event[]>([]);
  const [ready, setReady] = useState(false);

  const ids = events.map((event) => event.id).join(',');
  const eventsRef = useRef(events);
  eventsRef.current = events;

  useEffect(() => {
    const idList = ids ? ids.split(',') : [];
    if (!idList.length) return;
    let cancel = false;
    const current = eventsRef.current;

    (async () => {
      const chunks: string[][] = [];
      for (let i = 0; i < idList.length; i += 80) chunks.push(idList.slice(i, i + 80));

      const dateRows: DateRow[] = [];
      for (const chunk of chunks) {
        dateRows.push(...await loadDateRows(chunk));
      }

      const byEvent = groupActiveRows(dateRows);
      const nextSpans = new Map<string, ScheduleSpan>();
      current.forEach((event) => {
        nextSpans.set(event.id, spanFromDateRows(event, byEvent.get(event.id)));
      });

      const today = calendarDayInZone();
      const now = new Date();
      // Yesterday (and the day before, for overnight ends) stay in play through the 12h window.
      const lookback = addDays(today, -21);
      const kindMap = new Map<string, CategoryKind>();
      const concerts = new Set<string>();
      const [{ data: relations, error: relError }, { data: categories, error: catError }, { data: alwaysOn }, { data: started }] = await Promise.all([
        supabase.from('event_category_relations').select('event_id, category_id'),
        supabase.from('categories').select('id, name'),
        supabase.from('events').select('id, title, slug, image_url, city, location, date, time, price, currency, is_permanent, attraction_type, featured, status').eq('status', 'PUBLISHED').eq('is_permanent', true),
        supabase.from('events').select('id, title, slug, image_url, city, location, date, time, price, currency, is_permanent, attraction_type, featured, status').eq('status', 'PUBLISHED').gte('date', lookback).lt('date', today),
      ]);
      const extraIds = ((started ?? []) as { id: string }[]).map((event) => event.id).filter((id) => !idList.includes(id));
      if (extraIds.length) {
        const extraRows = await loadDateRows(extraIds);
        groupActiveRows(extraRows).forEach((rows, eventId) => {
          const list = byEvent.get(eventId) ?? [];
          byEvent.set(eventId, [...list, ...rows]);
        });
        (started ?? []).forEach((event) => {
          const row = event as Event;
          nextSpans.set(row.id, spanFromDateRows(row, byEvent.get(row.id)));
        });
      }

      if (!relError && !catError) {
        const names = new Map<string, string>();
        (categories ?? []).forEach((cat: { id: string; name?: string; slug?: string }) => {
          names.set(cat.id, `${cat.name ?? ''} ${cat.slug ?? ''}`);
        });
        (relations ?? []).forEach((rel: { event_id: string; category_id: string }) => {
          const kind = categoryKind(names.get(rel.category_id));
          if (kind !== 'other') kindMap.set(rel.event_id, kind);
          if (kind === 'concert') concerts.add(rel.event_id);
        });
      }

      const stillRunning = ((started ?? []) as Event[]).filter((event) => {
        const span = nextSpans.get(event.id) ?? spanFor(event);
        return event.is_permanent || !isPastSpan(span, now);
      });

      if (!cancel) {
        setSpans(nextSpans);
        setKinds(kindMap);
        setConcertIds(concerts);
        setPermanent((alwaysOn ?? []) as Event[]);
        setRunning(stillRunning);
        setReady(true);
      }
    })();

    return () => {
      cancel = true;
    };
  }, [ids]);

  return { spans, kinds, concertIds, permanent, running, ready };
}
