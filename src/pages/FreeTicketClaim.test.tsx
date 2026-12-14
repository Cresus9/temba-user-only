import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../services/freeTicketClaimService', () => ({
  fetchFreeClaimStatus: vi.fn(),
  claimFreeTicket: vi.fn(),
}));
vi.mock('../services/guestTicketService', () => ({ persistGuestWallet: vi.fn() }));
vi.mock('../components/SEO/PageSEO', () => ({ default: () => null }));
vi.mock('../components/design/TicketPass', () => ({
  default: (p: { qrValue?: string; eventTitle: string }) => <div data-testid="pass">{p.eventTitle}|{p.qrValue}</div>,
}));
vi.mock('../components/design/StoreBadges', () => ({ default: () => <div>badges</div> }));
vi.mock('../components/CountryCodeSelector', () => ({ default: () => <span>+226</span> }));
vi.mock('../utils/ticketService', () => ({ ticketQrPayload: (id: string) => `qr-${id}` }));

import FreeTicketClaim from './FreeTicketClaim';
import { claimFreeTicket, fetchFreeClaimStatus } from '../services/freeTicketClaimService';

const event = {
  slug: 'zone-1',
  title: 'Festival de la Zone 1',
  date: '2026-12-19',
  time: '09:00',
  venue: 'Lycée Bangré Yiguia',
  city: 'Ouagadougou',
  image_url: null,
  ticketName: 'Entrée standard',
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/billet-offert/zone-1']}>
      <Routes>
        <Route path="/billet-offert/:slug" element={<FreeTicketClaim />} />
      </Routes>
    </MemoryRouter>,
  );

describe('FreeTicketClaim', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows the live counter and the form when open', async () => {
    vi.mocked(fetchFreeClaimStatus).mockResolvedValue({ status: 'open', remaining: 150, total: 200, event });
    renderPage();
    expect(await screen.findByText(/150 billets offerts restants/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Recevoir mon billet/ })).toBeTruthy();
  });

  it('shows the sold-out state with a link to buy normally and no form', async () => {
    vi.mocked(fetchFreeClaimStatus).mockResolvedValue({ status: 'exhausted', remaining: 0, total: 200, event });
    renderPage();
    expect(await screen.findByText('Tous les billets offerts ont été distribués')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Acheter un billet' }).getAttribute('href')).toBe('/e/zone-1');
    expect(screen.queryByRole('button', { name: /Recevoir mon billet/ })).toBeNull();
  });

  it('does not call the service when the form is invalid', async () => {
    vi.mocked(fetchFreeClaimStatus).mockResolvedValue({ status: 'open', remaining: 10, total: 200, event });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Recevoir mon billet/ }));
    expect(await screen.findByText('Entrez votre nom complet.')).toBeTruthy();
    expect(claimFreeTicket).not.toHaveBeenCalled();
  });

  it('claims with an e-mail and shows the QR and the e-mail notice', async () => {
    vi.mocked(fetchFreeClaimStatus).mockResolvedValue({ status: 'open', remaining: 10, total: 200, event });
    vi.mocked(claimFreeTicket).mockResolvedValue({
      status: 'created',
      ticketId: 'abcdef12-0000-0000-0000-000000000000',
      orderId: 'o1',
      token: 't1',
      emailSent: true,
      holder: 'Awa Traoré',
      event,
    });
    renderPage();
    await userEvent.type(await screen.findByLabelText('Nom complet'), 'Awa Traoré');
    await userEvent.click(screen.getByRole('button', { name: /E-mail/ }));
    await userEvent.type(screen.getByLabelText('Adresse e-mail'), 'awa@exemple.com');
    await userEvent.click(screen.getByRole('button', { name: /Recevoir mon billet/ }));
    await waitFor(() => expect(screen.getByTestId('pass').textContent).toContain('qr-abcdef12'));
    expect(claimFreeTicket).toHaveBeenCalledWith(expect.objectContaining({ slug: 'zone-1', name: 'Awa Traoré', email: 'awa@exemple.com' }));
    expect(screen.getByText(/envoyé par e-mail/)).toBeTruthy();
    expect(screen.getByText(/capture d’écran/)).toBeTruthy();
  });

  it('shows the already-claimed state', async () => {
    vi.mocked(fetchFreeClaimStatus).mockResolvedValue({ status: 'open', remaining: 10, total: 200, event });
    vi.mocked(claimFreeTicket).mockResolvedValue({ status: 'already_claimed' });
    renderPage();
    await userEvent.type(await screen.findByLabelText('Nom complet'), 'Awa Traoré');
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '70123456');
    await userEvent.click(screen.getByRole('button', { name: /Recevoir mon billet/ }));
    expect(await screen.findByText('Un billet a déjà été retiré avec ce contact')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Retrouver mon billet' }).getAttribute('href')).toBe('/find-tickets');
  });
});
