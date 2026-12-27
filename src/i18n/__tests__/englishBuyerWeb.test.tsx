import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { detectLocale, LOCALE_STORAGE_KEY, getActiveLocale, setActiveLocale, dateLocale } from '../locale';
import { tx } from '../messages';
import { TranslationProvider, useTranslation } from '../../context/TranslationContext';
import LanguageSelector from '../../components/common/LanguageSelector';
import { formatCalendarDate, formatCurrency } from '../../utils/formatters';
import { eventPricePresentation } from '../../utils/labels';
import { displayDayRange } from '../dates';

vi.mock('../../lib/supabase-client', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: async () => ({ data: [], error: null }),
      }),
    }),
  },
}));

function setBrowser({ languages, timeZone, search }: { languages?: string[]; timeZone?: string; search?: string }) {
  Object.defineProperty(window.navigator, 'languages', { value: languages ?? ['fr-FR'], configurable: true });
  Object.defineProperty(window.navigator, 'language', { value: (languages ?? ['fr-FR'])[0], configurable: true });
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);
  window.history.replaceState({}, '', '/' + (search ?? ''));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  setActiveLocale('fr');
  document.documentElement.lang = 'fr';
});

describe('detectLocale order', () => {
  it('uses ?lang= over everything else', () => {
    expect(detectLocale({ search: '?lang=en', stored: 'fr', languages: ['fr-FR'] })).toEqual({ locale: 'en', fromUrl: true });
    expect(detectLocale({ search: '?lang=fr', stored: 'en', languages: ['en-US'], timeZone: 'America/New_York' })).toEqual({ locale: 'fr', fromUrl: true });
  });

  it('uses the saved choice before browser signals', () => {
    expect(detectLocale({ stored: 'fr', languages: ['en-US'], timeZone: 'America/Chicago' }).locale).toBe('fr');
    expect(detectLocale({ stored: 'en', languages: ['fr-FR'], timeZone: 'Africa/Ouagadougou' }).locale).toBe('en');
  });

  it('picks English for an English browser or a US timezone', () => {
    expect(detectLocale({ languages: ['en-GB'] }).locale).toBe('en');
    expect(detectLocale({ languages: ['fr-FR'], timeZone: 'America/Los_Angeles' }).locale).toBe('en');
    expect(detectLocale({ languages: ['fr-FR'], timeZone: 'Pacific/Honolulu' }).locale).toBe('en');
  });

  it('falls back to French for Burkina / Francophone visitors', () => {
    expect(detectLocale({ languages: ['fr-FR'], timeZone: 'Africa/Ouagadougou' }).locale).toBe('fr');
    expect(detectLocale({ languages: ['fr-BF', 'en-US'], timeZone: 'Africa/Abidjan' }).locale).toBe('fr');
    expect(detectLocale({}).locale).toBe('fr');
    expect(detectLocale({ search: '?lang=de', stored: 'xx' , languages: ['fr'] }).locale).toBe('fr');
  });
});

function Probe() {
  const { locale } = useTranslation();
  return <span data-testid="locale">{locale}</span>;
}

describe('TranslationProvider', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts in English for a US visitor and sets html lang', () => {
    setBrowser({ languages: ['en-US'], timeZone: 'America/New_York' });
    render(<TranslationProvider><Probe /></TranslationProvider>);
    expect(screen.getByTestId('locale').textContent).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('starts in French for a Burkina visitor', () => {
    setBrowser({ languages: ['fr-FR'], timeZone: 'Africa/Ouagadougou' });
    render(<TranslationProvider><Probe /></TranslationProvider>);
    expect(screen.getByTestId('locale').textContent).toBe('fr');
    expect(document.documentElement.lang).toBe('fr');
  });

  it('ignores the legacy locale key that was force-written to fr', () => {
    localStorage.setItem('locale', 'fr');
    setBrowser({ languages: ['en-US'], timeZone: 'America/New_York' });
    render(<TranslationProvider><Probe /></TranslationProvider>);
    expect(screen.getByTestId('locale').textContent).toBe('en');
  });

  it('saves ?lang= as the visitor choice', () => {
    setBrowser({ languages: ['fr-FR'], timeZone: 'Africa/Ouagadougou', search: '?lang=en' });
    render(<TranslationProvider><Probe /></TranslationProvider>);
    expect(screen.getByTestId('locale').textContent).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  });

  it('switching with FR | EN updates localStorage and html lang', () => {
    setBrowser({ languages: ['fr-FR'], timeZone: 'Africa/Ouagadougou' });
    render(<TranslationProvider><LanguageSelector /><Probe /></TranslationProvider>);
    expect(screen.getByTestId('locale').textContent).toBe('fr');
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByTestId('locale').textContent).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(getActiveLocale()).toBe('en');
    fireEvent.click(screen.getByRole('button', { name: 'Français' }));
    expect(screen.getByTestId('locale').textContent).toBe('fr');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('fr');
    expect(document.documentElement.lang).toBe('fr');
  });
});

describe('buyer strings', () => {
  const pairs: [string, string][] = [
    ['Événements', 'Events'],
    ['Se connecter', 'Sign in'],
    ['Mes billets', 'My tickets'],
    ['Déconnexion', 'Sign out'],
    ['Billetterie officielle · Burkina Faso · Côte d’Ivoire', 'Official ticketing · Events & Live Shows'],
    ['Les meilleures sorties, réservées en FCFA.', 'The best events, booked in seconds.'],
    ['Artiste, événement, lieu', 'Artist, event, venue'],
    ['Toutes les villes', 'All cities'],
    ['Toutes les dates', 'All dates'],
    ['À la une', 'Featured'],
    ['Ce soir', 'Tonight'],
    ['Ce week-end', 'This weekend'],
    ['Cette semaine', 'This week'],
    ['Tout voir', 'See all'],
    ['Prix bientôt disponible', 'Price coming soon'],
    ['Complet', 'Sold out'],
    ['Dès 2 000 FCFA', 'From 2 000 FCFA'],
    ['Billets', 'Tickets'],
    ['Choisissez vos dates', 'Choose your dates'],
    ['1 séance choisie', '1 session selected'],
    ['Acheter', 'Buy'],
    ['Partager', 'Share'],
    ['Vente pas encore ouverte', 'Sales not open yet'],
    ['Organisateur vérifié', 'Verified organizer'],
    ['Lieu', 'Venue'],
    ['Total', 'Total'],
    ['Payer', 'Pay'],
    ['Télécharger le PDF', 'Download PDF'],
    ['À venir', 'Upcoming'],
    ['Passés', 'Past'],
  ];

  it('returns natural English in en and the unchanged French in fr', () => {
    for (const [fr, en] of pairs) {
      expect(tx(fr, 'en')).toBe(en);
      expect(tx(fr, 'fr')).toBe(fr);
    }
  });

  it('never turns an unpriced event into Free / Gratuit', () => {
    const label = eventPricePresentation({ price: 0, ticket_types: [] }).label;
    expect(label).toBe('Prix bientôt disponible');
    expect(tx(label, 'en')).toBe('Price coming soon');
    expect(tx(label, 'en')).not.toMatch(/free/i);
    expect(tx(label, 'fr')).not.toMatch(/gratuit/i);
  });
});

describe('date and price formatting by language', () => {
  it('formats dates in en-US when English and keeps fr-FR otherwise', () => {
    setActiveLocale('fr');
    const fr = formatCalendarDate('2026-12-26', { weekday: 'short', day: 'numeric', month: 'short' });
    expect(fr).toMatch(/sam\./);
    expect(dateLocale()).toBe('fr-FR');
    setActiveLocale('en');
    const en = formatCalendarDate('2026-12-26', { weekday: 'short', day: 'numeric', month: 'short' });
    expect(en).toBe('Sat, Dec 26');
    expect(formatCurrency(19.99, 'USD')).toBe('$19.99');
    expect(displayDayRange('2026-12-19', '2026-12-20')).toBe('December 19 – 20, 2026');
    setActiveLocale('fr');
    expect(formatCurrency(2000, 'XOF')).toContain('F');
  });
});
