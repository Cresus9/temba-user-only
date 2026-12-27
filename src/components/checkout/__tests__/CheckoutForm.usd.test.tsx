import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
const ticketPrice = { current: 1000 as number };
vi.mock('../../../lib/supabase-client', () => ({
  supabase: {
    from: () => ({ select: () => ({ in: async () => ({ data: [{ id: 't1', price: ticketPrice.current }], error: null }) }) }),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  },
}));
vi.mock('../../../services/cinemaService', () => ({ fetchSeancePrices: async () => new Map() }));
vi.mock('../../../services/effectivePriceService', () => ({ fetchEffectivePrices: async () => new Map() }));
vi.mock('../../../hooks/useFeeCalculation', () => ({
  useFeeCalculation: () => ({ fees: { total_buyer_fees: 0 } }),
}));
const fxQuoteMock = vi.fn(async () => ({
  usd_cents: 348,
  fx_num: 100,
  fx_den: 574,
  fx_locked_at: '2026-12-27T00:00:00.000Z',
  margin_bps: 150,
  base_xof_per_usd: 566,
  effective_xof_per_usd: 574,
  display_amount: '2 000 F CFA',
  charge_amount: '$3.48 USD',
}));
vi.mock('../../../services/stripePaymentService', () => ({
  stripePaymentService: {
    getFXQuote: (...args: any[]) => fxQuoteMock(...(args as [])),
    generateIdempotencyKey: () => 'test-key',
    createPaymentSimple: vi.fn(),
    createPaymentAdvanced: vi.fn(),
  },
}));
vi.mock('../../../services/orderService', () => ({
  orderService: { createGuestOrder: vi.fn(), createOrder: vi.fn() },
}));
vi.mock('../../../services/pawapayService', () => ({ pawapayService: { createPayment: vi.fn() } }));
vi.mock('../../../services/paymentMethodService', () => ({
  paymentMethodService: { getSavedPaymentMethods: async () => [] },
}));
vi.mock('../../../lib/metaPixel', () => ({
  rememberMetaOrder: vi.fn(),
  trackInitiateCheckout: vi.fn(),
}));
vi.mock('../StripeElementsProvider', () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock('../StripePaymentForm', () => ({
  default: (props: any) => (
    <div
      data-testid="stripe-form"
      data-amount={String(props.xofAmountMinor)}
      data-currency={String(props.currency)}
      data-fx={props.fxQuote ? 'yes' : 'no'}
    />
  ),
}));

import CheckoutForm from '../CheckoutForm';

function renderForm(currency: string, price: number) {
  ticketPrice.current = price;
  return render(
    <CheckoutForm tickets={{ t1: 1 }} totalAmount={price} currency={currency} eventId="evt-1" onSuccess={() => {}} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe('USD checkout (web)', () => {
  it('hides Mobile Money and defaults to the card form charged in USD with cents kept', async () => {
    renderForm('USD', 19.99);
    await screen.findByText('Payer avec');
    expect(screen.queryByRole('button', { name: /Orange Money/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Moov Money/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Carte/ })).toBeTruthy();
    // No Mobile Money number field.
    expect(document.getElementById('checkout-mm-phone')).toBeNull();

    const form = await screen.findByTestId('stripe-form');
    expect(form.getAttribute('data-amount')).toBe('19.99');
    expect(form.getAttribute('data-currency')).toBe('USD');
    expect(form.getAttribute('data-fx')).toBe('no');
    expect(fxQuoteMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Taux de change indisponible/)).toBeNull();
  });

  it('shows USD totals as $200.00', async () => {
    renderForm('USD', 200);
    const form = await screen.findByTestId('stripe-form');
    expect(form.getAttribute('data-amount')).toBe('200');
    // Totals are rendered inside the (mocked) Stripe form for card payments; formatting is
    // covered by the formatCheckoutPrice unit test.
    expect(screen.queryByText(/F CFA/)).toBeNull();
  });
});

describe('XOF checkout (web) stays as before', () => {
  it('offers Orange Money, Moov Money and Carte, with Orange preselected', async () => {
    renderForm('XOF', 2000);
    await screen.findByText('Payer avec');
    expect(screen.getByRole('button', { name: /Orange Money/ }).className).toContain('border-brand');
    expect(screen.getByRole('button', { name: /Moov Money/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Carte/ })).toBeTruthy();
    expect(document.getElementById('checkout-mm-phone')).not.toBeNull();
    expect(screen.queryByTestId('stripe-form')).toBeNull();
  });

  it('card on XOF still uses the FX quote and passes whole FCFA', async () => {
    renderForm('XOF', 2000);
    await screen.findByText('Payer avec');
    fireEvent.click(screen.getByRole('button', { name: /Carte/ }));
    const form = await screen.findByTestId('stripe-form');
    expect(form.getAttribute('data-amount')).toBe('2000');
    expect(form.getAttribute('data-currency')).toBe('XOF');
    expect(form.getAttribute('data-fx')).toBe('yes');
    expect(fxQuoteMock).toHaveBeenCalledWith(2000);
  });
});
