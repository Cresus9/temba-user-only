import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Event, TicketType } from '../../types/event';
import EventTicketPanel, { type PanelDate } from './EventTicketPanel';
import { dropIncompatibleQty, needsPerDateLists, tiersForDate } from '../../utils/perDateTiers';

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

const boboDates: PanelDate[] = [
  { id: day1Id, date: '2026-12-26', start_time: '16:00', end_time: '02:00', status: 'ACTIVE' },
  { id: day2Id, date: '2026-12-27', start_time: '16:00', end_time: '02:00', status: 'ACTIVE' },
];

const boboTiers: TicketType[] = [
  {
    id: 'ee97fb2f-0433-4bca-a84d-882aa08725ad',
    event_id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
    name: 'Jour 1 — 26 déc.',
    description: 'Accès Jour 1 (26 décembre 2026)',
    price: 2000,
    quantity: 500,
    available: 500,
    max_per_order: 10,
    sales_enabled: true,
    event_date_id: day1Id,
  },
  {
    id: '02375569-6b31-4651-b896-251b4bbdc79c',
    event_id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
    name: 'Jour 2 — 27 déc.',
    description: 'Accès Jour 2 (27 décembre 2026)',
    price: 5000,
    quantity: 500,
    available: 500,
    max_per_order: 10,
    sales_enabled: true,
    event_date_id: day2Id,
  },
  {
    id: 'old-tier',
    event_id: 'f0c41a75-0814-48f8-94b8-a53fe035a838',
    name: 'Entrée Standard',
    description: '',
    price: 3000,
    quantity: 500,
    available: 500,
    max_per_order: 10,
    sales_enabled: false,
    event_date_id: null,
  },
];

function boboEvent(ticketTypes: TicketType[] = boboTiers): Event {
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

describe('perDateTiers helpers', () => {
  it('keeps tiers with null event_date_id on every date and scopes date-tied tiers', () => {
    const mixed = [
      { id: 'all', event_date_id: null },
      { id: 'd1', event_date_id: day1Id },
      { id: 'd2', event_date_id: day2Id },
    ];
    expect(tiersForDate(mixed, day1Id).map((t) => t.id)).toEqual(['all', 'd1']);
    expect(tiersForDate(mixed, day2Id).map((t) => t.id)).toEqual(['all', 'd2']);
    expect(needsPerDateLists(mixed, [day1Id])).toBe(false);
    expect(needsPerDateLists(mixed, [day1Id, day2Id])).toBe(true);
    expect(needsPerDateLists([{ id: 'all', event_date_id: null }], [day1Id, day2Id])).toBe(false);
  });

  it('drops quantities belonging to unselected dates', () => {
    const out = dropIncompatibleQty(
      { 'ee97fb2f-0433-4bca-a84d-882aa08725ad': 2, '02375569-6b31-4651-b896-251b4bbdc79c': 1 },
      boboTiers,
      [day2Id],
    );
    expect(out).toEqual({ '02375569-6b31-4651-b896-251b4bbdc79c': 1 });
  });
});

describe('EventTicketPanel per-date ticket tiers', () => {
  it('shows only Jour 1 on Dec 26 and switches cleanly to Jour 2 (5 000 F) on Dec 27', () => {
    mockNavigate.mockClear();
    render(
      <MemoryRouter>
        <EventTicketPanel event={boboEvent()} dates={boboDates} />
      </MemoryRouter>,
    );

    // Default: Dec 26 selected -> only Jour 1 (2 000 F)
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    expect(screen.queryByText('Jour 2 — 27 déc.')).not.toBeInTheDocument();
    expect(screen.getAllByText(/2\D000\s*F\s*CFA/i).length).toBeGreaterThan(0);

    // Toggle Dec 27 on -> both dates selected, each gets its own tier list
    const day2Chip = screen.getAllByRole('button', { name: /dim. 27 déc./i })[0];
    fireEvent.click(day2Chip);
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    // 1x 2000 + 1x 5000 = 7 000 F CFA
    expect(screen.getAllByText(/7\D000\s*F\s*CFA/i).length).toBeGreaterThan(0);

    // Toggle Dec 26 off -> only Dec 27 remains, showing ONLY Jour 2 at 5 000 F CFA
    const day1Chip = screen.getAllByRole('button', { name: /sam. 26 déc./i })[0];
    fireEvent.click(day1Chip);
    expect(screen.queryByText('Jour 1 — 26 déc.')).not.toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(screen.getAllByText(/5\D000\s*F\s*CFA/i).length).toBeGreaterThan(0);

    // Buying sends only Jour 2 on day2Id
    const buyBtn = screen.getByRole('button', { name: /Acheter 1 billet/i });
    fireEvent.click(buyBtn);
    expect(mockNavigate).toHaveBeenCalledWith('/checkout', {
      state: expect.objectContaining({
        tickets: { '02375569-6b31-4651-b896-251b4bbdc79c': 1 },
        eventDateId: day2Id,
        totals: expect.objectContaining({ subtotal: 5000, total: 5000 }),
      }),
    });
  });

  it('sends distinct per-date lineAllocations when both Day 1 and Day 2 are purchased together', () => {
    mockNavigate.mockClear();
    render(
      <MemoryRouter>
        <EventTicketPanel event={boboEvent()} dates={boboDates} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getAllByRole('button', { name: /dim. 27 déc./i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Acheter 2 billets/i }));

    expect(mockNavigate).toHaveBeenCalledWith('/checkout', {
      state: expect.objectContaining({
        tickets: {
          'ee97fb2f-0433-4bca-a84d-882aa08725ad': 1,
          '02375569-6b31-4651-b896-251b4bbdc79c': 1,
        },
        eventDateId: null,
        eventDateIds: [day1Id, day2Id],
        lineAllocations: [
          { ticket_type_id: 'ee97fb2f-0433-4bca-a84d-882aa08725ad', event_date_id: day1Id, quantity: 1 },
          { ticket_type_id: '02375569-6b31-4651-b896-251b4bbdc79c', event_date_id: day2Id, quantity: 1 },
        ],
        totals: expect.objectContaining({ subtotal: 7000, total: 7000 }),
      }),
    });
  });

  it('keeps backwards compatibility when all tiers have event_date_id = null', () => {
    const legacyTiers = boboTiers.slice(0, 2).map((t) => ({ ...t, event_date_id: null }));
    render(
      <MemoryRouter>
        <EventTicketPanel event={boboEvent(legacyTiers)} dates={boboDates} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
  });
});

describe('EventTicketPanel per-date tiers — simpler day/ticket behaviour', () => {
  const setup = () =>
    render(
      <MemoryRouter>
        <EventTicketPanel event={boboEvent()} dates={boboDates} />
      </MemoryRouter>,
    );
  const chip = (name: RegExp) => screen.getAllByRole('button', { name })[0];

  it('hides the Retirer rows and the shared-quantity note on per-date events', () => {
    setup();
    fireEvent.click(chip(/dim\. 27 déc\./i));
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(screen.queryByText(/^Retirer$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Les quantités choisies s’appliquent/)).not.toBeInTheDocument();
    expect(screen.getByText('2 séances choisies')).toBeInTheDocument();
  });

  it('unselects a day when its ticket goes to 0, and reselecting shows it again at 1', async () => {
    setup();
    fireEvent.click(chip(/dim\. 27 déc\./i));
    // Day 1 starts at 1; minus -> 0 -> Day 1 unselected, only Day 2 left.
    fireEvent.click(screen.getByRole('button', { name: /Retirer Jour 1/ }));
    await screen.findByText('1 séance choisie');
    expect(screen.queryByText('Jour 1 — 26 déc.')).not.toBeInTheDocument();
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(chip(/sam\. 26 déc\./i)).toHaveAttribute('aria-pressed', 'false');

    // Tap Day 1 again -> both selected, Day 1 back at 1.
    fireEvent.click(chip(/sam\. 26 déc\./i));
    expect(screen.getByText('Jour 1 — 26 déc.')).toBeInTheDocument();
    expect(screen.getByText('2 séances choisies')).toBeInTheDocument();
    expect(screen.getAllByText(/7\D000\s*F\s*CFA/i).length).toBeGreaterThan(0);
  });

  it('unselects the only selected day at 0 without trapping the buyer', async () => {
    setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'Retirer' })[0]);
    await screen.findByText('Choisissez vos dates');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Jour 1 — 26 déc.')).not.toBeInTheDocument();
    expect(chip(/sam\. 26 déc\./i)).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(chip(/dim\. 27 déc\./i));
    expect(screen.getByText('Jour 2 — 27 déc.')).toBeInTheDocument();
    expect(screen.getAllByText(/5\D000\s*F\s*CFA/i).length).toBeGreaterThan(0);
  });
});
