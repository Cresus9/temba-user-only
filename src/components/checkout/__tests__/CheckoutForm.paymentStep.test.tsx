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
const otpInput = () => document.getElementById('checkout-otp') as HTMLInputElement | null;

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
    expect(mmPhone()!.getAttribute('autocomplete')).toBe('off');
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
    expect(screen.getByTestId('missing-hint').textContent).toBe('Il manque votre numéro et votre code à 6 chiffres');
    fireEvent.change(nameInput()!, { target: { value: 'Awa Traoré' } });
    expect(screen.getByTestId('missing-hint').textContent).toBe('Il manque votre numéro et votre code à 6 chiffres');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    expect(screen.getByTestId('missing-hint').textContent).toBe('Il manque votre code à 6 chiffres');
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
    expect(screen.queryByTestId('missing-hint')).toBeNull();
  });

  it('Payer with an empty name and a valid number sends Invité, never an empty name', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: false, orderId: null } as any);
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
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
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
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
    expect(await screen.findByText('Un numéro burkinabè a 8 chiffres. Il en manque 6.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
  });

  it('refuses a 7-digit Burkina number before sending payment', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '5728743' } });
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    expect(await screen.findByText('Un numéro burkinabè a 8 chiffres. Il en manque 1.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
  });

  it('warns when Orange Money is selected with a Moov prefix, without blocking', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '71 34 31 50' } });
    const warning = await screen.findByTestId('orange-prefix-warning');
    expect(warning.textContent).toMatch(/Moov Africa/);
    expect(warning.textContent).toMatch(/\*144\*4\*6/);
    fireEvent.click(tile(/Moov Money/));
    expect(screen.queryByTestId('orange-prefix-warning')).toBeNull();
  });
});

describe('Orange Money — the 6-digit code is asked before Payer', () => {
  it('shows the USSD code with the order amount and the code field up front', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    expect(screen.getByTestId('orange-otp-step')).toBeTruthy();
    expect(screen.getByTestId('orange-ussd').textContent).toBe('*144*4*6*1000#');
    expect(screen.getByText(/code à 6 chiffres/, { selector: 'b' })).toBeTruthy();
    const input = otpInput()!;
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.getAttribute('pattern')).toBe('[0-9]*');
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    // the code field comes before the Payer button
    expect(input.compareDocumentPosition(document.getElementById('checkout-pay')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps only digits (spaces and letters are stripped)', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(otpInput()!, { target: { value: '48 29-1a5' } });
    expect(otpInput()!.value).toBe('482915');
    fireEvent.change(otpInput()!, { target: { value: '12ab34' } });
    expect(otpInput()!.value).toBe('1234');
    expect(otpInput()!.value).toMatch(/^\d*$/);
  });

  it('pastes a full Orange Money SMS and keeps only the 6-digit code', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    const sms =
      'Orange Money: votre code de paiement est 482915. Valable 10 min. Ne le communiquez a personne.';
    fireEvent.paste(otpInput()!, { clipboardData: { getData: () => sms } });
    expect(otpInput()!.value).toBe('482915');
  });

  it('refuses fewer than 6 digits with a clear message and sends nothing', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.change(otpInput()!, { target: { value: '4829' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    expect(await screen.findByText('Le code doit avoir 6 chiffres : il en manque 2.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
    expect(pawapayService.createPayment).not.toHaveBeenCalled();
  });

  it('refuses an empty code', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    expect(await screen.findByText('Entrez le code à 6 chiffres reçu par SMS.')).toBeTruthy();
    expect(orderService.createGuestOrder).not.toHaveBeenCalled();
  });

  it('Moov Money has no code field', async () => {
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.click(tile(/Moov Money/));
    expect(otpInput()).toBeNull();
    expect(screen.queryByTestId('orange-otp-step')).toBeNull();
  });

  it('sends the 6-digit code with the first payment request', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'o1', token: 't' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(Object.assign(new Error('x'), { code: 'INVALID_OTP_CODE' }));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.change(otpInput()!, { target: { value: '482 915' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
    expect(vi.mocked(pawapayService.createPayment).mock.calls[0][0].preAuthorisationCode).toBe('482915');
  });

  it('INVALID_OTP_CODE: friendly message, code cleared, number kept, retry possible', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'o1', token: 't' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(Object.assign(new Error('Le paiement n’a pas pu démarrer.'), { code: 'INVALID_OTP_CODE' }));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(nameInput()!, { target: { value: 'Awa Traoré' } });
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    const alert = await screen.findByTestId('mm-pay-error');
    expect(alert.textContent).toContain('Vérifiez votre code à 6 chiffres ou générez-en un nouveau');
    expect(alert.textContent).toContain('*144*4*6*1000#');
    expect(alert.querySelector('a')!.getAttribute('href')).toBe('https://wa.me/22674750815');
    expect(alert.innerHTML).not.toContain('75581026');
    await waitFor(() => expect(otpInput()!.value).toBe(''));
    expect(mmPhone()!.value).toBe('70 12 34 56');
    expect(nameInput()!.value).toBe('Awa Traoré');
    // retry with a fresh code is possible right away
    vi.mocked(pawapayService.createPayment).mockClear();
    fireEvent.change(otpInput()!, { target: { value: '111222' } });
    expect(screen.queryByTestId('mm-pay-error')).toBeNull();
    fireEvent.click(document.getElementById('checkout-pay')!);
    await waitFor(() => expect(pawapayService.createPayment).toHaveBeenCalled());
  });

  it('insufficient balance: tells the buyer what to do', async () => {
    vi.mocked(orderService.createGuestOrder).mockResolvedValue({ success: true, orderId: 'o1', token: 't' } as any);
    vi.mocked(pawapayService.createPayment).mockRejectedValue(Object.assign(new Error('Solde insuffisant sur votre compte Mobile Money.'), { code: 'INSUFFICIENT_BALANCE' }));
    renderForm();
    await screen.findByText('Payer avec');
    fireEvent.change(mmPhone()!, { target: { value: '70 12 34 56' } });
    fireEvent.change(otpInput()!, { target: { value: '482915' } });
    fireEvent.click(document.getElementById('checkout-pay')!);
    const alert = await screen.findByTestId('mm-pay-error');
    expect(alert.textContent).toContain('Solde insuffisant sur votre compte Orange Money');
  });
});
