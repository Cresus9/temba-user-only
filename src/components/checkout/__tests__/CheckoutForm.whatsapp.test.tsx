import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

// No network, no payments: every dependency that could write is mocked.
const rpcMock = vi.hoisted(() => vi.fn());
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
    rpc: rpcMock,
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
vi.mock('../../../services/pawapayService', () => ({ pawapayService: { createPayment: vi.fn() } }));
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
import { pawapayService } from '../../../services/pawapayService';

function renderForm() {
  return render(
    <CheckoutForm tickets={{ t1: 1 }} totalAmount={1000} currency="XOF" eventId="evt-1" onSuccess={() => {}} />,
  );
}

const mmPhone = () => document.getElementById('checkout-mm-phone') as HTMLInputElement | null;
const cardPhone = () => document.getElementById('guest-checkout-phone') as HTMLInputElement | null;
const optIn = () => document.getElementById('checkout-whatsapp-optin') as HTMLInputElement | null;
const tile = (label: RegExp) => screen.getByRole('button', { name: label });
/** Orange Money (default) now asks for the SMS code before Payer. */
const fillOrangeOtp = () => {
  const otp = document.getElementById('checkout-otp') as HTMLInputElement | null;
  if (otp) fireEvent.change(otp, { target: { value: '482915' } });
};

beforeEach(() => {
  vi.clearAllMocks();
  rpcMock.mockResolvedValue({ data: { success: true }, error: null });
  Element.prototype.scrollIntoView = vi.fn();
});

describe('Checkout — « Recevoir mes billets sur WhatsApp »', () => {
  it('Mobile Money: the line is there, unchecked with no number, pre-checked once a number is typed', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.getByText('Recevoir mes billets sur WhatsApp')).toBeTruthy();
    expect(optIn()!.checked).toBe(false);
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    expect(optIn()!.checked).toBe(true);
  });

  it('once the buyer unchecks it, typing more digits does not re-check it', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(optIn()!);
    expect(optIn()!.checked).toBe(false);
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 57' } });
    expect(optIn()!.checked).toBe(false);
  });

  it('copy: no "Gratuit", no promo wording', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    const box = screen.getByTestId('whatsapp-optin');
    expect(box.textContent).not.toMatch(/gratuit/i);
    expect(box.textContent).toMatch(/Pas de publicité/);
  });

  it('Carte (guest): the line only appears once a phone number is typed, then pre-checked', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Carte/));
    await waitFor(() => expect(cardPhone()).not.toBeNull());
    expect(optIn()).toBeNull();
    fireEvent.change(cardPhone()!, { target: { value: '70 12 34 56' } });
    expect(optIn()!.checked).toBe(true);
  });

  it('Payer with the box checked: the choice is saved on the order with the guest token, then payment continues', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'order-1', token: 'guest-tok' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(new Error('stop here'));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fillOrangeOtp();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
    expect(rpcMock).toHaveBeenCalledWith('set_order_whatsapp_opt_in', {
      p_order_id: 'order-1', p_opt_in: true, p_phone: '+22670123456', p_guest_token: 'guest-tok',
    });
  });

  it('Payer with the box unchecked: nothing is saved, payment continues', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'order-1', token: 'guest-tok' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(new Error('stop here'));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(optIn()!);
    fillOrangeOtp();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
    expect(rpcMock).not.toHaveBeenCalledWith('set_order_whatsapp_opt_in', expect.anything());
  });

  it('migration not applied (RPC fails): payment still goes ahead, guest checkout keeps working', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'function not found' } });
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'order-1', token: 'guest-tok' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(new Error('stop here'));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fillOrangeOtp();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
  });
});

const marketing = () => document.getElementById('checkout-whatsapp-marketing-optin') as HTMLInputElement | null;

describe('Checkout — « Recevoir les nouveaux événements Temba sur WhatsApp » (marketing, separate consent)', () => {
  it('is unchecked by default, also when a number is typed and the ticket box gets pre-checked', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.getByText('Recevoir les nouveaux événements Temba sur WhatsApp')).toBeTruthy();
    expect(marketing()!.checked).toBe(false);
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    expect(optIn()!.checked).toBe(true);
    expect(marketing()!.checked).toBe(false);
    expect(screen.getByTestId('whatsapp-marketing-optin').textContent).toMatch(/STOP/);
    expect(screen.getByTestId('whatsapp-marketing-optin').textContent).not.toMatch(/gratuit/i);
  });
  it('ticket box only: marketing consent is never recorded', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'order-1', token: 'guest-tok' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(new Error('stop here'));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fillOrangeOtp();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
    expect(rpcMock).toHaveBeenCalledWith('set_order_whatsapp_opt_in', expect.anything());
    expect(rpcMock).not.toHaveBeenCalledWith('set_whatsapp_marketing_opt_in', expect.anything());
  });
  it('ticked: saved with the order, the number and the guest token, then payment continues', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'order-1', token: 'guest-tok' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(new Error('stop here'));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(marketing()!);
    fillOrangeOtp();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
    expect(rpcMock).toHaveBeenCalledWith('set_whatsapp_marketing_opt_in', {
      p_order_id: 'order-1', p_phone: '+22670123456', p_guest_token: 'guest-tok',
    });
  });
  it('Carte (guest): appears with the number, unchecked', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Carte/));
    await waitFor(() => expect(cardPhone()).not.toBeNull());
    expect(marketing()).toBeNull();
    fireEvent.change(cardPhone()!, { target: { value: '70 12 34 56' } });
    expect(marketing()!.checked).toBe(false);
  });
});
