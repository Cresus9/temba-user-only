import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import { categoryKind, ouagaInstant, spanFor } from '../eventDisplay';
import {
  isSaleSoon,
  newestFirst,
  nextSevenDays,
  onlyFeaturedEvents,
  runsOnDay,
  secondConcertCity,
  selectHomeHeroEvents,
} from '../homeFeed';

function event(partial: Partial<Event> & { id: string }): Event {
  return {
    title: partial.title ?? partial.id,
    description: '',
    date: partial.date ?? '2026-12-11',
    time: '20:00',
    location: 'Ouagadougou',
    image_url: '',
    price: 5000,
    currency: 'XOF',
    capacity: 0,
    tickets_sold: 0,
    status: 'PUBLISHED',
    featured: false,
    city: 'Ouagadougou',
    ...partial,
  } as Event;
}

describe('categoryKind', () => {
  it('maps cinema, concerts, festivals and sport from category names', () => {
    expect(categoryKind('Cinéma')).toBe('cinema');
    expect(categoryKind('Concerts de Musique')).toBe('concert');
    expect(categoryKind('Festivals')).toBe('festival');
    expect(categoryKind('Sports')).toBe('sport');
    expect(categoryKind('Football')).toBe('sport');
  });
});

describe('onlyFeaturedEvents', () => {
  it('keeps only featured, non-permanent, upcoming events and does not fall back', () => {
    const featured = event({ id: 'a', featured: true, date: '2026-12-20' });
    const ordinary = event({ id: 'b', featured: false, date: '2026-12-11', image_url: 'https://example.com/x.jpg' });
    const permanent = event({ id: 'c', featured: true, is_permanent: true, date: '2026-01-01' });
    const past = event({ id: 'd', featured: true, date: '2026-11-01' });
    const spans = new Map([
      [featured.id, spanFor(featured)],
      [ordinary.id, spanFor(ordinary)],
      [permanent.id, spanFor(permanent)],
      [past.id, spanFor(past)],
    ]);
    expect(onlyFeaturedEvents([featured, ordinary, permanent, past], spans, ouagaInstant('2026-12-03', 12, 0)).map((row) => row.id)).toEqual(['a']);
  });

  it('keeps a featured single-day event on its event day', () => {
    const featured = event({ id: 'today', featured: true, date: '2026-12-20' });
    const spans = new Map([[featured.id, spanFor(featured)]]);
    expect(onlyFeaturedEvents([featured], spans, ouagaInstant('2026-12-20', 23, 59)).map((row) => row.id)).toEqual(['today']);
  });

  it('keeps a featured event through 11:59 the next day and drops it at 12:01', () => {
    const featured = event({ id: 'yesterday', featured: true, date: '2026-12-20' });
    const spans = new Map([[featured.id, spanFor(featured)]]);
    expect(onlyFeaturedEvents([featured], spans, ouagaInstant('2026-12-21', 0, 5)).map((row) => row.id)).toEqual(['yesterday']);
    expect(onlyFeaturedEvents([featured], spans, ouagaInstant('2026-12-21', 11, 59)).map((row) => row.id)).toEqual(['yesterday']);
    expect(onlyFeaturedEvents([featured], spans, ouagaInstant('2026-12-21', 12, 1))).toEqual([]);
  });
});

describe('selectHomeHeroEvents', () => {
  it('keeps a featured multi-day event on its final day when get-events omitted it', () => {
    const zone1 = event({
      id: 'zone1',
      featured: true,
      date: '2026-12-19',
      title: 'Festival de la Zone 1 – 5e édition',
      image_url: 'https://example.com/zone1.jpg',
    });
    const bobo = event({
      id: 'bobo',
      featured: true,
      date: '2026-12-26',
      title: 'Festival Bobo Ambiance – 5e édition',
      image_url: 'https://example.com/bobo.jpg',
    });
    const spans = new Map([
      [zone1.id, spanFor(zone1, { dates: ['2026-12-19', '2026-12-20'], min: '', max: '' })],
      [bobo.id, spanFor(bobo, { dates: ['2026-12-26', '2026-12-27'], min: '', max: '' })],
    ]);
    expect(selectHomeHeroEvents([bobo], [zone1], [], spans, ouagaInstant('2026-12-20', 21, 0)).map((row) => row.id)).toEqual(['zone1', 'bobo']);
  });

  it('keeps the multi-day featured event on the hero during the 12h window after its final date', () => {
    const zone1 = event({
      id: 'zone1',
      featured: true,
      date: '2026-12-19',
      image_url: 'https://example.com/zone1.jpg',
    });
    const bobo = event({
      id: 'bobo',
      featured: true,
      date: '2026-12-26',
      image_url: 'https://example.com/bobo.jpg',
    });
    const spans = new Map([
      [zone1.id, spanFor(zone1, { dates: ['2026-12-19', '2026-12-20'], min: '', max: '' })],
      [bobo.id, spanFor(bobo)],
    ]);
    expect(selectHomeHeroEvents([bobo], [zone1], [], spans, ouagaInstant('2026-12-21', 0, 5)).map((row) => row.id)).toEqual(['zone1', 'bobo']);
    expect(selectHomeHeroEvents([bobo], [zone1], [], spans, ouagaInstant('2026-12-21', 11, 59)).map((row) => row.id)).toEqual(['zone1', 'bobo']);
    expect(selectHomeHeroEvents([bobo], [zone1], [], spans, ouagaInstant('2026-12-21', 12, 1)).map((row) => row.id)).toEqual(['bobo']);
  });

  it('keeps a featured single-day event on the hero on its event day', () => {
    const featured = event({ id: 'today', featured: true, date: '2026-12-20', image_url: 'https://example.com/today.jpg' });
    const spans = new Map([[featured.id, spanFor(featured)]]);
    expect(selectHomeHeroEvents([featured], [], [], spans, ouagaInstant('2026-12-20', 23, 59)).map((row) => row.id)).toEqual(['today']);
  });
});

describe('isSaleSoon', () => {
  const now = new Date('2026-12-03T12:00:00');

  it('is true when no ticket type is on sale but a price is announced', () => {
    const row = event({
      id: 'soon',
      ticket_types: [{ id: 't', name: 'Standard', description: '', price: 5000, quantity: 10, available: 10, sales_enabled: false }] as Event['ticket_types'],
    });
    expect(isSaleSoon(row, now)).toBe(true);
  });

  it('reads a date-only sales_start_date without UTC shift', () => {
    const row = event({ id: 'later', sales_start_date: '2026-12-20' });
    expect(isSaleSoon(row, now)).toBe(true);
    expect(isSaleSoon(event({ id: 'opened', sales_start_date: '2026-11-01' }), now)).toBe(false);
  });
});

describe('nextSevenDays and runsOnDay', () => {
  it('starts today and labels the first day Auj.', () => {
    const days = nextSevenDays('2026-12-03');
    expect(days).toHaveLength(7);
    expect(days[0]).toEqual({ key: '2026-12-03', label: 'Auj.', date: 3 });
    expect(days[1].key).toBe('2026-12-04');
    expect(days[3].key).toBe('2026-12-06');
  });

  it('matches an event on a day in its span', () => {
    const row = event({ id: 'fest', date: '2026-12-04' });
    const span = { dates: ['2026-12-04', '2026-12-05'], min: '2026-12-04', max: '2026-12-05' };
    expect(runsOnDay(row, span, '2026-12-05')).toBe(true);
    expect(runsOnDay(row, span, '2026-12-11')).toBe(false);
  });

  it('treats days between span endpoints as running, like overlaps()', () => {
    const row = event({ id: 'fest', date: '2026-12-01' });
    const span = { dates: ['2026-12-01', '2026-12-10'], min: '2026-12-01', max: '2026-12-10' };
    expect(runsOnDay(row, span, '2026-12-05')).toBe(true);
    expect(runsOnDay(row, span, '2026-11-30')).toBe(false);
  });
});

describe('newestFirst', () => {
  it('orders by created_at and drops rows without it', () => {
    const a = event({ id: 'old', created_at: '2026-11-01T10:00:00Z' });
    const b = event({ id: 'new', created_at: '2026-12-01T10:00:00Z' });
    const c = event({ id: 'none' });
    expect(newestFirst([a, b, c], 8).map((row) => row.id)).toEqual(['new', 'old']);
  });
});

describe('secondConcertCity', () => {
  it('offers Bobo from Ouaga, and Ouaga from any other city', () => {
    expect(secondConcertCity('Ouagadougou')).toEqual({ key: 'bobo', name: 'Bobo-Dioulasso' });
    expect(secondConcertCity('Bobo-Dioulasso')).toEqual({ key: 'ouaga', name: 'Ouagadougou' });
    expect(secondConcertCity('Abidjan')).toEqual({ key: 'ouaga', name: 'Ouagadougou' });
    expect(secondConcertCity('Toutes les villes')).toBeNull();
  });
});
