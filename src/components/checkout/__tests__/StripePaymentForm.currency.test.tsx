import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('react-hot-toast', () => {
  const t: any = vi.fn();
  t.error = vi.fn();
  t.success = vi.fn();
  return { default: t, toast: t };
});
vi.mock('@stripe/react-stripe-js', () => ({
  useStripe: () => ({ confirmCardPayment: vi.fn(async () => ({ paymentIntent: { status: 'succeeded' } })) }),
  useElements: () => ({ getElement: () => ({}) }),
  CardElement: () => <div data-testid="card-element" />,
}));
const createPaymentSimple = vi.fn(async () => ({ clientSecret: 'cs', paymentId: 'p1', paymentToken: 'tok', orderId: 'o1' }));
const createPaymentAdvanced = vi.fn(async () => ({ clientSecret: 'cs', paymentId: 'p1', paymentToken: 'tok', orderId: 'o1' }));
vi.mock('../../../services/stripePaymentService', () => ({
  stripePaymentService: {
    generateIdempotencyKey: () => 'k',
    createPaymentSimple: (...a: any[]) => createPaymentSimple(...(a as [])),
    createPaymentAdvanced: (...a: any[]) => createPaymentAdvanced(...(a as [])),
  },
}));
vi.mock('../../../services/orderService', () => ({ orderService: { createOrder: vi.fn() } }));
vi.mock('../../../services/guestTicketService', () => ({
  persistGuestWallet: vi.fn(),
  realGuestEmail: (e: string) => e,
  resolveGuestEmail: (e?: string, p?: string) => e || p || '',
}));

import StripePaymentForm from '../StripePaymentForm';

const fxQuote = {
  usd_cents: 348, fx_num: 100, fx_den: 574, fx_locked_at: '2026-12-27T00:00:00.000Z', margin_bps: 150,
  base_xof_per_usd: 566, effective_xof_per_usd: 574, display_amount: '', charge_amount: '',
};

function renderPay(props: Record<string, unknown>) {
  return render(
    <StripePaymentForm
      eventId="evt-1"
      guestEmail="buyer@example.com"
      tickets={{ t1: 1 }}
      onSuccess={() => {}}
      onError={() => {}}
      isProcessing={false}
      setIsProcessing={() => {}}
      xofAmountMinor={0}
      {...(props as any)}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('StripePaymentForm payload by currency', () => {
  it('USD $19.99: simple mode, currency USD, 1999 cents, no XOF conversion', async () => {
    renderPay({ xofAmountMinor: 19.99, currency: 'USD', subtotal: 19.99, serviceFees: 0 });
    expect(screen.getAllByText('$19.99').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Payer avec la carte/ }));
    await waitFor(() => expect(createPaymentSimple).toHaveBeenCalled());
    const [amount, currency, , options] = createPaymentSimple.mock.calls[0] as any[];
    expect(amount).toBe(1999);
    expect(currency).toBe('USD');
    expect(options.amount_is_minor).toBe(true);
    expect(createPaymentAdvanced).not.toHaveBeenCalled();
  });

  it('USD $200.00: 20000 cents even if an FX quote were passed', async () => {
    renderPay({ xofAmountMinor: 200, currency: 'USD', fxQuote, subtotal: 200, serviceFees: 0 });
    fireEvent.click(screen.getByRole('button', { name: /Payer avec la carte/ }));
    await waitFor(() => expect(createPaymentSimple).toHaveBeenCalled());
    const [amount, currency] = createPaymentSimple.mock.calls[0] as any[];
    expect(amount).toBe(20000);
    expect(currency).toBe('USD');
    expect(createPaymentAdvanced).not.toHaveBeenCalled();
  });

  it('XOF 2000 with FX quote: unchanged advanced mode (whole FCFA)', async () => {
    renderPay({ xofAmountMinor: 2000, currency: 'XOF', fxQuote, subtotal: 2000, serviceFees: 0 });
    fireEvent.click(screen.getByRole('button', { name: /Payer avec la carte/ }));
    await waitFor(() => expect(createPaymentAdvanced).toHaveBeenCalled());
    expect((createPaymentAdvanced.mock.calls[0] as any[])[0]).toBe(2000);
    expect(createPaymentSimple).not.toHaveBeenCalled();
  });

  it('XOF 2000 without FX quote: unchanged simple mode (2000, XOF, minor)', async () => {
    renderPay({ xofAmountMinor: 2000, currency: 'XOF' });
    fireEvent.click(screen.getByRole('button', { name: /Payer avec la carte/ }));
    await waitFor(() => expect(createPaymentSimple).toHaveBeenCalled());
    const [amount, currency, , options] = createPaymentSimple.mock.calls[0] as any[];
    expect(amount).toBe(2000);
    expect(currency).toBe('XOF');
    expect(options.amount_is_minor).toBe(true);
  });
});
