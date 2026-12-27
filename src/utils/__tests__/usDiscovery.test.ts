import { describe, expect, it } from 'vitest';
import type { Event } from '../../types/event';
import {
  cityKey,
  cityName,
  eventToday,
  isPastSpan,
  listingClosesAt,
  spanFor,
} from '../eventDisplay';
import {
  ALL_CITIES,
  hasNewYorkEvents,
  homeCityOptions,
  isUsTimeZone,
  readSavedHomeCity,
  resolveInitialHomeCity,
  saveHomeCity,
} from '../homeCity';

const ev = (fields: Partial<Event>): Event => ({ id: 'e', title: 'T', date: '2026-12-27', ...fields } as Event);

describe('cityKey', () => {
  it('recognizes New York, New York City and NYC', () => {
    expect(cityKey(ev({ city: 'New York' }))).toBe('newyork');
    expect(cityKey(ev({ city: 'New York City' }))).toBe('newyork');
    expect(cityKey(ev({ city: 'NYC' }))).toBe('newyork');
    expect(cityKey(ev({ city: 'new york, NY' }))).toBe('newyork');
    expect(cityName(cityKey(ev({ city: 'NYC' })))).toBe('New York');
  });

  it('keeps Ouagadougou, Bobo-Dioulasso and Abidjan exactly as before', () => {
    expect(cityKey(ev({ city: 'Ouagadougou' }))).toBe('ouaga');
    expect(cityKey(ev({ city: 'Bobo-Dioulasso' }))).toBe('bobo');
    expect(cityKey(ev({ city: 'Abidjan' }))).toBe('abidjan');
    expect(cityKey(ev({ city: 'Koudougou' }))).toBe('other');
    expect(cityName('ouaga')).toBe('Ouagadougou');
    expect(cityName('bobo')).toBe('Bobo-Dioulasso');
    expect(cityName('abidjan')).toBe('Abidjan');
    expect(cityName('other')).toBe('other');
  });

  it('gives other US cities a normalized key and display name', () => {
    const atlanta = ev({ city: 'Atlanta', country_code: 'US', timezone: 'America/New_York' });
    expect(cityKey(atlanta)).toBe('atlanta');
    expect(cityName(cityKey(atlanta))).toBe('Atlanta');
  });
});

describe('event-timezone today', () => {
  // 01:00 UTC on Dec 28 = 01:00 in Ouagadougou (Dec 28) but 20:00 ET on Dec 27 in New York.
  const now = new Date('2026-12-28T01:00:00Z');

  it('is still Dec 27 in New York while it is already Dec 28 in Ouagadougou', () => {
    const ouagaToday = '2026-12-28';
    expect(eventToday({ timezone: 'Africa/Ouagadougou' }, ouagaToday, now)).toBe('2026-12-28');
    expect(eventToday({}, ouagaToday, now)).toBe('2026-12-28');
    expect(eventToday({ timezone: 'America/New_York' }, ouagaToday, now)).toBe('2026-12-27');
  });

  it('keeps a New York evening event listed after Ouagadougou midnight', () => {
    const ny = spanFor(ev({ date: '2026-12-27', time: '21:00', timezone: 'America/New_York' }));
    const ouaga = spanFor(ev({ date: '2026-12-27', time: '21:00' }));
    // Listed until 10:00 the next day, on the event's own clock.
    expect(listingClosesAt(ny.max, ny.startTime, ny.endTime, ny.timeZone)?.toISOString()).toBe('2026-12-28T17:00:00.000Z');
    expect(listingClosesAt(ouaga.max, ouaga.startTime, ouaga.endTime, ouaga.timeZone)?.toISOString()).toBe('2026-12-28T12:00:00.000Z');
    expect(isPastSpan(ny, new Date('2026-12-28T13:00:00Z'))).toBe(false);
    expect(isPastSpan(ny, new Date('2026-12-28T15:00:00Z'))).toBe(true);
    expect(isPastSpan(ouaga, new Date('2026-12-28T09:59:00Z'))).toBe(false);
    expect(isPastSpan(ouaga, new Date('2026-12-28T10:00:00Z'))).toBe(true);
    expect(isPastSpan(ouaga, new Date('2026-12-28T13:00:00Z'))).toBe(true);
  });

  it('moves Ouagadougou events to past at 10:00 the next day', () => {
    const span = spanFor(ev({ date: '2026-12-20', timezone: 'Africa/Ouagadougou' }));
    expect(isPastSpan(span, new Date('2026-12-21T09:59:00Z'))).toBe(false);
    expect(isPastSpan(span, new Date('2026-12-21T10:00:00Z'))).toBe(true);
  });
});

describe('smart initial home city', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
  };

  it('honors a saved manual pick', () => {
    const store = memory();
    saveHomeCity('Bobo-Dioulasso', store);
    const saved = readSavedHomeCity(store);
    expect(saved).toBe('Bobo-Dioulasso');
    expect(resolveInitialHomeCity({ saved, timeZone: 'America/New_York', eventsLoaded: true, hasNewYork: true })).toBe('Bobo-Dioulasso');
    expect(resolveInitialHomeCity({ saved: 'Ouagadougou', timeZone: 'America/Chicago', eventsLoaded: true, hasNewYork: true })).toBe('Ouagadougou');
  });

  it('defaults Burkina / Africa / unknown visitors to Ouagadougou', () => {
    for (const tz of ['Africa/Ouagadougou', 'Africa/Abidjan', 'Europe/Paris', '']) {
      expect(resolveInitialHomeCity({ saved: null, timeZone: tz, eventsLoaded: true, hasNewYork: true })).toBe('Ouagadougou');
      expect(resolveInitialHomeCity({ saved: null, timeZone: tz, eventsLoaded: false, hasNewYork: false })).toBe('Ouagadougou');
    }
  });

  it('defaults US visitors to New York only when New York events exist, never to an empty page', () => {
    expect(isUsTimeZone('America/New_York')).toBe(true);
    expect(isUsTimeZone('America/Los_Angeles')).toBe(true);
    expect(isUsTimeZone('America/Indiana/Indianapolis')).toBe(true);
    expect(isUsTimeZone('Africa/Ouagadougou')).toBe(false);
    expect(isUsTimeZone('America/Sao_Paulo')).toBe(false);
    expect(resolveInitialHomeCity({ timeZone: 'America/New_York', eventsLoaded: false, hasNewYork: false })).toBe(ALL_CITIES);
    expect(resolveInitialHomeCity({ timeZone: 'America/New_York', eventsLoaded: true, hasNewYork: true })).toBe('New York');
    expect(resolveInitialHomeCity({ timeZone: 'America/Denver', eventsLoaded: true, hasNewYork: false })).toBe(ALL_CITIES);
  });

  it('detects listed New York events and builds selector options', () => {
    expect(hasNewYorkEvents([ev({ city: 'Ouagadougou' })])).toBe(false);
    expect(hasNewYorkEvents([ev({ city: 'NYC' })])).toBe(true);
    expect(homeCityOptions([ev({ city: 'Ouagadougou' }), ev({ city: 'Koudougou' })])).toEqual([
      'Ouagadougou', 'Bobo-Dioulasso', 'Abidjan', 'New York', 'Koudougou', 'Toutes les villes',
    ]);
    expect(homeCityOptions([ev({ city: 'NYC' })])).toEqual([
      'Ouagadougou', 'Bobo-Dioulasso', 'Abidjan', 'New York', 'Toutes les villes',
    ]);
  });
});
