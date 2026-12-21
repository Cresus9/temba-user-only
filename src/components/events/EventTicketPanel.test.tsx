import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Event } from '../../types/event';
import EventTicketPanel, { type PanelDate } from './EventTicketPanel';

vi.mock('../../services/effectivePriceService', () => ({
  fetchEffectivePrices: async () => new Map(),
}));

const soonTicket = {
  id: 't1',
  event_id: 'e1',
  name: 'Entrée',
  description: '',
  price: 2000,
  quantity: 500,
  available: 500,
  max_per_order: 10,
  sales_enabled: false,
};

function event(partial: Partial<Event> = {}): Event {
  return {
    id: 'e1',
    title: 'Film test',
    description: '',
    date: '2026-12-21',
    time: '18:30',
    location: 'Ciné Burkina',
    image_url: '',
    price: 2000,
    currency: 'XOF',
    capacity: 500,
    tickets_sold: 0,
    status: 'PUBLISHED',
    featured: false,
    ticket_types: [soonTicket],
    ...partial,
  };
}

function cinemaDates(): PanelDate[] {
  const days = ['2026-12-21', '2026-12-22', '2026-12-23'];
  return days.flatMap((date) =>
    ['18:30', '20:30', '22:30'].map((start_time) => ({
      id: `${date}-${start_time}`,
      date,
      start_time,
      end_time: null,
      status: 'ACTIVE',
    })),
  );
}

function renderPanel(dates: PanelDate[], ticketTypes = [soonTicket]) {
  return render(
    <MemoryRouter>
      <EventTicketPanel event={event({ ticket_types: ticketTypes as Event['ticket_types'] })} dates={dates} />
    </MemoryRouter>,
  );
}

describe('EventTicketPanel séance schedule', () => {
  it('still shows upcoming cinema séances when sales are closed', () => {
    renderPanel(cinemaDates());
    expect(screen.getAllByText('Vente pas encore ouverte').length).toBeGreaterThan(0);
    expect(screen.getByText('Séances prévues')).toBeInTheDocument();
    expect(screen.getAllByText('18h30').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Vente pas encore ouverte/ })).toBeDisabled();
  });

  it('groups showtimes by day and hides past séances', () => {
    const dates: PanelDate[] = [
      { id: 'past', date: '2020-01-01', start_time: '18:30', end_time: '20:30', status: 'ACTIVE' },
      ...cinemaDates(),
    ];
    renderPanel(dates, [{ ...soonTicket, sales_enabled: true }]);
    expect(screen.getByText('Choisissez vos séances')).toBeInTheDocument();
    expect(screen.queryByText('Passé')).not.toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'Jours de séance' })).toBeInTheDocument();
    expect(screen.getAllByText('20h30').length).toBeGreaterThan(0);
  });

  it('keeps a two-day festival as direct date chips', () => {
    renderPanel(
      [
        { id: 'd1', date: '2026-12-24', start_time: '16:00', end_time: null, status: 'ACTIVE' },
        { id: 'd2', date: '2026-12-25', start_time: '16:00', end_time: null, status: 'ACTIVE' },
      ],
      [{ ...soonTicket, sales_enabled: true }],
    );
    expect(screen.getByText('Choisissez vos dates')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Jours de séance' })).not.toBeInTheDocument();
  });
});
