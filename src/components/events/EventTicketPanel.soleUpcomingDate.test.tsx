import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Event, TicketType } from '../../types/event';
import EventTicketPanel, { tierScopedDateId, type PanelDate } from './EventTicketPanel';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../../services/effectivePriceService', () => ({
  fetchEffectivePrices: async () => new Map(),
}));

vi.mock('../../hooks/useFeeCalculation', () => ({
  useFeeCalculation: () => ({ fees: { total_buyer_fees: 0 } }),
}));

const day1Id = 'bbf3fd25-5248-43f8-b8ff-cd34598f5934';
const day2Id = '8d6780f8-de80-46a7-86f3-06f71dd53817';
const day1TierId = 'ee97fb2f-0433-4bca-a84d-882aa08725ad';
const day2TierId = '02375569-6b31-4651-b896-251b4bbdc79c';

// Festival Bobo Ambiance: Day 1 = 26 Dec 16:00 -> 02:00, Day 2 = 27 Dec 16:00 -> 02:00.
const boboDates: PanelDate[] = [
  { id: day1Id, date: '2026-12-26', start_time: '16:00', end_time: '02:00', status: 'ACTIVE' },
  { id: day2Id, date: '2026-12-27', start_time: '16:00', end_time: '02:00', status: 'ACTIVE' },
];

function tier(partial: Partial<TicketType> & { id: string; name: string }): TicketType {
  return {
    event_id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
    description: '',
    price: 5000,
    quantity: 500,
    available: 500,
    max_per_order: 10,
    sales_enabled: true,
    event_date_id: null,
    ...partial,
  } as TicketType;
}

const day1Tier = tier({ id: day1TierId, name: 'Jour 1 — 26 déc.', price: 2000, event_date_id: day1Id });
const day2Tier = tier({ id: day2TierId, name: 'Jour 2 — 27 déc.', price: 5000, event_date_id: day2Id });
const globalTier = tier({ id: 'global-tier', name: 'Pass 2 jours', price: 6000, event_date_id: null });

function boboEvent(ticketTypes: TicketType[]): Event {
  return {
    id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
    title: 'Festival Bobo Ambiance – 5e édition',
    description: '',
    date: '2026-12-26',
    time: '16:00',
    location: 'Bobo-Dioulasso',
    image_url: '',
    price: 2000,
    currency: 'XOF',
    capacity: 1000,
    tickets_sold: 0,
    status: 'PUBLISHED',
    featured: false,
    ticket_types: ticketTypes,
  };
}

function renderPanel(ticketTypes: TicketType[]) {
  return render(
    <MemoryRouter>
      <EventTicketPanel event={boboEvent(ticketTypes)} dates={boboDates} />
    </MemoryRouter>,
  );
}

describe('EventTicketPanel — only Day 2 still upcoming (Day 1 past its 12h grace)', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    // Day 1 ends 27 Dec 02:00 + 12h grace = 27 Dec 14:00. Day 2 is still upcoming.
    vi.setSystemTime(new Date('2026-12-27T16:40:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hides the Day 1 tier, shows the Day 2 tier and labels the panel with Day 2', () => {
    renderPanel([day1Tier, day2Tier]);
    expect(screen.queryByText('Choisissez vos dates')).not.toBeInTheDocument();
    expect(screen.queryByText('Jour 1 — 26 déc.')).not.toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(screen.getByText(/dim\. 27 déc\./i)).toBeInTheDocument();
    expect(screen.queryByText(/sam\. 26 déc\./i)).not.toBeInTheDocument();
  });

  it('sends eventDateId = Day 2 (not Day 1) to checkout', () => {
    renderPanel([day1Tier, day2Tier]);
    fireEvent.click(screen.getByRole('button', { name: /Acheter 1 billet/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/checkout', {
      state: expect.objectContaining({
        tickets: { [day2TierId]: 1 },
        eventDateId: day2Id,
      }),
    });
  });

  it('keeps global tiers (event_date_id null) on sale next to the Day 2 tier', () => {
    renderPanel([day1Tier, day2Tier, globalTier]);
    expect(screen.queryByText('Jour 1 — 26 déc.')).not.toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(screen.getByText('Pass 2 jours')).toBeInTheDocument();
  });

  it('still defaults to Day 1 while both days are upcoming', () => {
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
    renderPanel([day1Tier, day2Tier]);
    expect(screen.getByText('Choisissez vos dates')).toBeInTheDocument();
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Acheter 1 billet/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/checkout', {
      state: expect.objectContaining({ eventDateId: day1Id }),
    });
  });
});

describe('tierScopedDateId', () => {
  const types = [day1Tier, day2Tier, globalTier];
  it('returns the shared date of date-scoped tiers', () => {
    expect(tierScopedDateId([{ ticket_type_id: day2TierId }], types)).toBe(day2Id);
    expect(tierScopedDateId([{ ticket_type_id: day2TierId }, { ticket_type_id: 'global-tier' }], types)).toBe(day2Id);
  });
  it('returns null for global-only or mixed-date selections', () => {
    expect(tierScopedDateId([{ ticket_type_id: 'global-tier' }], types)).toBeNull();
    expect(tierScopedDateId([{ ticket_type_id: day1TierId }, { ticket_type_id: day2TierId }], types)).toBeNull();
  });
});
