import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

// No network, no payments: every dependency that could write is mocked.
vi.mock('react-hot-toast', () => {
  const t: any = vi.fn();
  t.error = vi.fn();
  t.success = vi.fn();
  return { default: t, toast: t };
});
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, login: vi.fn() }),
}));
vi.mock('../../../lib/supabase-client', () => ({
  supabase: {
    from: () => ({ select: () => ({ in: async () => ({ data: [{ id: 't1', price: 1000 }], error: null }) }) }),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  },
}));
vi.mock('../../../services/cinemaService', () => ({ fetchSeancePrices: async () => new Map() }));
vi.mock('../../../services/effectivePriceService', () => ({ fetchEffectivePrices: async () => new Map() }));
vi.mock('../../../hooks/useFeeCalculation', () => ({
  useFeeCalculation: () => ({ fees: { total_buyer_fees: 0 } }),
}));
vi.mock('../../../services/stripePaymentService', () => ({
  stripePaymentService: { getFXQuote: () => new Promise(() => {}) },
}));
vi.mock('../../../services/orderService', () => ({
  orderService: { createGuestOrder: vi.fn(), createOrder: vi.fn() },
}));
vi.mock('../../../services/pawapayService', () => ({ pawapayService: {} }));
vi.mock('../../../services/paymentMethodService', () => ({
  paymentMethodService: { getSavedPaymentMethods: async () => [] },
}));
vi.mock('../../../services/guestTicketService', async () => {
  const actual = await vi.importActual<typeof import('../../../services/guestTicketService')>('../../../services/guestTicketService');
  return {
    ...actual,
    persistGuestWallet: vi.fn(),
    realGuestEmail: (e: string) => e,
    resolveGuestEmail: (e: string) => e,
  };
});
vi.mock('../../../lib/metaPixel', () => ({
  rememberMetaOrder: vi.fn(),
  trackInitiateCheckout: vi.fn(),
}));
vi.mock('../StripeElementsProvider', () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock('../StripePaymentForm', () => ({ default: () => <div data-testid="stripe-form" /> }));

import CheckoutForm from '../CheckoutForm';
import { orderService } from '../../../services/orderService';
import toast from 'react-hot-toast';

function renderForm() {
  return render(
    <CheckoutForm
      tickets={{ t1: 1 }}
      totalAmount={1000}
      currency="XOF"
      eventId="evt-1"
      onSuccess={() => {}}
    />,
  );
}

const nameInput = () => document.getElementById('guest-checkout-name') as HTMLInputElement | null;
const mmPhone = () => document.getElementById('checkout-mm-phone') as HTMLInputElement | null;
const cardEmail = () => document.getElementById('guest-checkout-email') as HTMLInputElement | null;
const cardPhone = () => document.getElementById('guest-checkout-phone') as HTMLInputElement | null;
const tile = (label: RegExp) => screen.getByRole('button', { name: label });

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe('Checkout payment step — method first, then only that method’s fields', () => {
  it('drops the intro copy and the big card header', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.queryByText(/Qui paie/)).toBeNull();
    expect(screen.queryByText('Étape de paiement')).toBeNull();
    expect(screen.queryByText(/Orange Money, Moov Money ou carte/)).toBeNull();
    expect(screen.queryByText(/Gratuit/i)).toBeNull();
  });

  it('shows the three method tiles before any field, Orange preselected', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    const orange = tile(/Orange Money/);
    expect(orange.className).toContain('border-brand');
    expect(tile(/Moov Money/).className).not.toContain('border-brand bg-brand/5');
    expect(tile(/Carte/)).toBeTruthy();
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(orange.compareDocumentPosition(nameInput()!) & FOLLOWING).toBeTruthy();
    expect(orange.compareDocumentPosition(mmPhone()!) & FOLLOWING).toBeTruthy();
  });

  it('Orange Money: name + mobile money number only (no email, no card phone)', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(nameInput()).not.toBeNull();
    expect(mmPhone()).not.toBeNull();
    expect(screen.getByText('Numéro Orange Money')).toBeTruthy();
    expect(cardEmail()).toBeNull();
    expect(cardPhone()).toBeNull();
  });

  it('Moov Money: same two fields, labelled for Moov', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Moov Money/));
    expect(screen.getByText('Numéro Moov Money')).toBeTruthy();
    expect(nameInput()).not.toBeNull();
    expect(mmPhone()).not.toBeNull();
    expect(cardEmail()).toBeNull();
  });

  it('Carte: name + email + phone, and no mobile money number', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Carte/));
    await waitFor(() => expect(cardEmail()).not.toBeNull());
    expect(nameInput()).not.toBeNull();
    expect(cardPhone()).not.toBeNull();
    expect(mmPhone()).toBeNull();
    expect(screen.queryByText(/Numéro Orange Money/)).toBeNull();
  });

  it('switching back to Orange removes the card-only fields', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Carte/));
    await waitFor(() => expect(cardEmail()).not.toBeNull());
    fireEvent.click(tile(/Orange Money/));
    expect(cardEmail()).toBeNull();
    expect(cardPhone()).toBeNull();
    expect(mmPhone()).not.toBeNull();
  });

  it('keeps « Sans compte / J’ai un compte » as a compact link and the account login still opens', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(screen.getByRole('button', { name: /J’ai un compte/ }));
    expect(screen.getByRole('button', { name: /Se connecter et payer/ })).toBeTruthy();
    expect(nameInput()).toBeNull();
    expect(screen.queryByText('Payer avec')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Payer sans compte/ }));
    expect(nameInput()).not.toBeNull();
    expect(mmPhone()).not.toBeNull();
  });

  it('shows one short secure line', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.getAllByText(/Paiement sécurisé · aucun débit sans votre validation/)).toHaveLength(1);
    expect(screen.queryByText(/pawaPay ou carte bancaire via Stripe/)).toBeNull();
  });

  it('uses the right keyboards and autocomplete hints', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(nameInput()!.getAttribute('autocomplete')).toBe('name');
    expect(mmPhone()!.getAttribute('inputmode')).toBe('tel');
    expect(mmPhone()!.getAttribute('type')).toBe('tel');
    expect(mmPhone()!.getAttribute('autocomplete')).toBe('tel-national');
    // +226 is the prefilled dial code
    expect(screen.getByText('+226')).toBeTruthy();
    fireEvent.click(tile(/Carte/));
    await waitFor(() => expect(cardEmail()).not.toBeNull());
    expect(cardEmail()!.getAttribute('autocomplete')).toBe('email');
    expect(cardEmail()!.getAttribute('inputmode')).toBe('email');
    expect(cardPhone()!.getAttribute('inputmode')).toBe('tel');
  });

  it('labels Nom complet as optional and only asks for the number next to Payer', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.getAllByText(/Nom complet/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('(facultatif)').length).toBeGreaterThan(0);
    expect(screen.getByTestId('missing-hint').textContent).toBe('Il manque votre numéro');
    fireEvent.change(nameInput()!, { target: { value: 'Awa Traoré' } });
    expect(screen.getByTestId('missing-hint').textContent).toBe('Il manque votre numéro');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    expect(screen.queryByTestId('missing-hint')).toBeNull();
  });

  it('Payer with an empty name and a valid number sends Invité, never an empty name', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: false, orderId: null } as any);
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(orderService.createGuestOrder).toHaveBeenCalled());
    const payload = vi.mocked(orderService.createGuestOrder).mock.calls[0][0];
    expect(payload.name).toBe('Invité');
    expect(payload.name).not.toBe('');
    expect(screen.queryByText('Indiquez votre nom pour continuer.')).toBeNull();
    expect(toast.error).not.toHaveBeenCalledWith('Veuillez entrer votre nom');
  });

  it('Payer with a typed name keeps that name', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: false, orderId: null } as any);
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(nameInput()!, { target: { value: '  Awa Traoré  ' } });
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(orderService.createGuestOrder).toHaveBeenCalled());
    expect(vi.mocked(orderService.createGuestOrder).mock.calls[0][0].name).toBe('Awa Traoré');
  });

  it('Payer with a name but no number shows an inline number error (same validation as before)', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(nameInput()!, { target: { value: 'Awa Traoré' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    expect(await screen.findByText('Entrez votre numéro.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
    fireEvent.change(mmPhone()!, { target: { value: '12' } });
    expect(screen.queryByText('Entrez votre numéro.')).toBeNull();
    fireEvent.click(document.getElementById('checkout-pay')!);
    expect(await screen.findByText('Numéro invalide. Vérifiez-le.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
  });
});
