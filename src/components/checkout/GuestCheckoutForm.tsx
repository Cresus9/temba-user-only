import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Mail, User, CreditCard, Loader, Check } from 'lucide-react';
import { persistGuestWallet, resolveGuestEmail } from '../../services/guestTicketService';
import { orderService } from '../../services/orderService';
import { pawapayService } from '../../services/pawapayService';
import { orderDateFields, type LineAllocation } from '../../utils/lineAllocations';
import { supabase } from '../../lib/supabase-client';
import toast from 'react-hot-toast';
import { formatCheckoutPrice } from '../../utils/formatters';
import { buyerPayableTotal } from '../../utils/checkoutTotals';
import { fetchEffectivePrices } from '../../services/effectivePriceService';
import { extractOtp, isOtpDigitKey, otpFromUserInput, otpValidationMessage } from '../../utils/orangeMoneyOtp';
import { burkinaPhoneValidationMessage, orangePrefixWarning } from '../../utils/burkinaMobileMoney';
import { useTx } from '../../context/TranslationContext';

/**
 * Normalize a phone input to E.164-ish for Burkina Faso (+226).
 * - Strips any non-digits.
 * - If the digits already start with `226` and are long enough, returns `+<digits>`.
 * - Otherwise prepends `+226`.
 * Returns empty string if there are no digits.
 */
function toInternationalPhone(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('226') && digits.length >= 10) return `+${digits}`;
  return `+226${digits}`;
}

interface GuestCheckoutFormProps {
  tickets: { [key: string]: number };
  totalAmount: number;
  currency: string;
  eventId: string;
  /** Extra amount from venue service add-ons selected on the checkout page */
  addonTotal?: number;
  eventDateId?: string | null;
  /** Several dates only. */
  lineAllocations?: LineAllocation[] | null;
  onSuccess: (orderId: string) => void;
}

export default function GuestCheckoutForm({
  tickets,
  totalAmount,
  currency,
  eventId,
  addonTotal = 0,
  eventDateId: eventDateIdProp = null,
  lineAllocations: lineAllocationsProp = null,
  onSuccess
}: GuestCheckoutFormProps) {
  const tx = useTx();
  const { event_date_id: eventDateId, line_allocations: lineAllocations } = orderDateFields(eventDateIdProp, lineAllocationsProp);
  // Function to clear cart for specific event
  const clearCartForEvent = (eventId: string) => {
    try {
      const cartData = localStorage.getItem('temba_cart_selections');
      if (cartData) {
        const cartState = JSON.parse(cartData);
        if (cartState[eventId]) {
          delete cartState[eventId];
          if (Object.keys(cartState).length === 0) {
            localStorage.removeItem('temba_cart_selections');
          } else {
            localStorage.setItem('temba_cart_selections', JSON.stringify(cartState));
          }
          window.dispatchEvent(new Event('cartUpdated'));
          console.log('🛒 Cart cleared for event:', eventId);
        }
      }
    } catch (error) {
      console.error('Error clearing cart:', error);
    }
  };

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    provider: 'orange', // Only Orange Money supported for now (Wave / Moov coming later)
    preAuthorisationCode: '', // OTP code for Orange Money (required for ORANGE_BFA)
    cardNumber: '',
    expiryDate: '',
    cvv: '',
    cardholderName: '',
    billingAddress: '',
    billingCity: '',
    billingCountry: ''
  });
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'mobile_money'>('mobile_money');
  const [submitting, setSubmitting] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [pricedSelections, setPricedSelections] = useState<Array<{ ticket_type_id: string; quantity: number; price: number }>>([]);

  // Fetch ticket prices
  useEffect(() => {
    const loadPrices = async () => {
      const ids = Object.keys(tickets);
      if (ids.length === 0) { setPricedSelections([]); return; }
      const [{ data }, live] = await Promise.all([
        supabase.from('ticket_types').select('id, price').in('id', ids),
        fetchEffectivePrices(ids, null),
      ]);
      const map = new Map((data || []).map((t: any) => [t.id, Number(t.price || 0)]));
      // Server price (presale tier) replaces the regular price; empty map = regular price.
      live.forEach((effective, id) => map.set(id, effective.price));
      setPricedSelections(Object.entries(tickets).map(([id, q]) => ({ ticket_type_id: id, quantity: Number(q), price: map.get(id) || 0 })));
    };
    loadPrices();
  }, [tickets]);

  // Calculate grand total for OTP USSD code display (after pricedSelections is declared)
  // Use useMemo to recalculate when pricedSelections changes
  const otpExampleAmount = useMemo(() => {
    if (pricedSelections.length === 0) {
      return Math.max(1, buyerPayableTotal(totalAmount));
    }
    const subtotal = pricedSelections.reduce((sum, it) => sum + it.price * it.quantity, 0);
    return Math.max(1, buyerPayableTotal(subtotal));
  }, [pricedSelections, totalAmount]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      setNameError(true);
      toast.error(tx('Veuillez entrer votre nom'));
      const el = nameInputRef.current;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.setTimeout(() => el.focus(), 250);
      }
      return;
    }
    setNameError(false);
    setSubmitting(true);

    try {
      // ═══════════════════════════════════════════════════════
      // ✅ CARD PAYMENTS - Use existing guest order flow
      // ═══════════════════════════════════════════════════════
      if (paymentMethod === 'card') {
        const result: any = await orderService.createGuestOrder({
          email: formData.email,
          name: formData.name,
          phone: toInternationalPhone(formData.phone),
          eventId,
          ticketQuantities: tickets,
          eventDateId,
          lineAllocations,
          paymentMethod: 'CARD',
          paymentDetails: {
            cardNumber: formData.cardNumber,
            expiryDate: formData.expiryDate,
            cvv: formData.cvv,
            cardholderName: formData.cardholderName || formData.name,
            billingAddress: formData.billingAddress,
            billingCity: formData.billingCity,
            billingCountry: formData.billingCountry
          } as any
        });

        if (result.orderId && result.token) {
          persistGuestWallet({
            token: result.token,
            orderId: result.orderId,
            phone: toInternationalPhone(formData.phone),
            email: formData.email,
          });
        }

        if (result.success && result.paymentUrl) {
          // Stripe flow for guests
        localStorage.setItem('paymentDetails', JSON.stringify({
          orderId: result.orderId,
          paymentToken: result.paymentToken,
          eventId: eventId,
          method: 'credit_card',
          isGuest: true,
          guestToken: result.token,
        }));

          if (result.paymentUrl) {
            window.location.href = result.paymentUrl;
          }
        } else if (result.orderId) {
          clearCartForEvent(eventId);
          onSuccess(result.orderId);
          toast.success(tx('Commande créée avec succès !'));
        } else {
          throw new Error(tx('Aucun ID de commande retourné'));
        }
        return;
      }

      // ═══════════════════════════════════════════════════════
      // ⚠️ MOBILE MONEY - Use pawaPay for guest checkout
      // ═══════════════════════════════════════════════════════
      const guestPhoneError = burkinaPhoneValidationMessage(formData.phone, '+226');
      if (guestPhoneError) {
        setPhoneError(guestPhoneError);
        toast.error(guestPhoneError);
        setSubmitting(false);
        return;
      }
      if (formData.provider === 'orange' && formData.preAuthorisationCode) {
        const otpMessage = otpValidationMessage(extractOtp(formData.preAuthorisationCode));
        if (otpMessage) {
          setOtpError(otpMessage);
          toast.error(otpMessage);
          setSubmitting(false);
          return;
        }
      }

      // Create guest order first
      const intlPhone = toInternationalPhone(formData.phone);
      const otpToSend = formData.preAuthorisationCode ? extractOtp(formData.preAuthorisationCode) : undefined;
      const orderResult: any = await orderService.createGuestOrder({
        email: '',
        name: formData.name,
        phone: intlPhone,
        eventId,
        ticketQuantities: tickets,
        eventDateId,
        lineAllocations,
        paymentMethod: 'MOBILE_MONEY',
        paymentDetails: {
          provider: formData.provider,
          phone: intlPhone,
          preAuthorisationCode: otpToSend || undefined
        } as any
      });

      if (!orderResult.success || !orderResult.orderId) {
        throw new Error('Failed to create guest order');
      }

      if (orderResult.token) {
        persistGuestWallet({
          token: orderResult.token,
          orderId: orderResult.orderId,
          phone: intlPhone,
        });
      }

      // Prepare ticket lines for pawaPay
      const ticketLines = pricedSelections.map(selection => ({
        ticket_type_id: selection.ticket_type_id,
        quantity: selection.quantity,
        price_major: selection.price,
        currency: 'XOF'
      }));

      // Advertised ticket price + add-ons only. Buyers do not pay a platform fee.
      const subtotal = pricedSelections.reduce((sum, it) => sum + it.price * it.quantity, 0);
      const grandTotal = buyerPayableTotal(subtotal, addonTotal);

      // Create pawaPay payment
      const idempotencyKey = `web-pawapay-${Date.now()}-${Math.random().toString(36).substring(7)}`;
      const pawapayResponse = await pawapayService.createPayment({
        idempotency_key: idempotencyKey,
        user_id: undefined, // Guest checkout
        buyer_email: resolveGuestEmail('', intlPhone) || undefined,
        event_id: eventId,
        order_id: orderResult.orderId,
        event_date_id: eventDateId || null,
        ...(lineAllocations ? { line_allocations: lineAllocations } : {}),
        ticket_lines: ticketLines,
        amount_major: grandTotal,
        price_mode: 'effective',
        currency: 'XOF',
        method: 'mobile_money',
        phone: intlPhone,
        provider: formData.provider, // Map to pawaPay format
        preAuthorisationCode: otpToSend || undefined, // OTP for second attempt (if provided)
        return_url: `${window.location.origin}/payment/success?order=${orderResult.orderId}`,
        cancel_url: `${window.location.origin}/payment/cancelled?order=${orderResult.orderId}`,
        description: `Billets d'événement (Invité) - ${eventId}`,
        ...(orderResult.token ? { guest_token: orderResult.token } : {}),
      });

      // ✅ BEST CASE: Payment URL redirect available (no OTP needed!)
      if (pawapayResponse.has_payment_redirect && pawapayResponse.payment_url) {
        console.log('🚀 Redirecting guest to pawaPay payment page (no OTP needed)');
        
        // Store payment details
        localStorage.setItem('paymentDetails', JSON.stringify({
          orderId: orderResult.orderId,
          paymentToken: pawapayResponse.transaction_id || pawapayResponse.payment_token,
          paymentId: pawapayResponse.payment_id,
          eventId: eventId,
          provider: 'pawapay',
          method: 'mobile_money',
          isGuest: true,
          guestToken: orderResult.token,
        }));

        // Use window.location.assign for smoother flow (same tab)
        window.location.assign(pawapayResponse.payment_url);
        return; // Exit - user will be redirected
      }

      // ⚠️ PRE_AUTH_REQUIRED: Show OTP field (fallback case)
      if (pawapayResponse.requires_pre_auth || pawapayResponse.error === 'PRE_AUTH_REQUIRED') {
        // Show the pre-authorization code field
        const preAuthField = document.getElementById('pre-auth-field-guest');
        if (preAuthField) {
          preAuthField.classList.remove('hidden');
          preAuthField.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        
        // Show helpful message with hint about auto-SMS
        setSubmitting(false);
        return; // Don't proceed, wait for user to enter OTP and retry
      }

      // ❌ ERROR: Payment creation failed
      if (!pawapayResponse.success) {
        throw new Error(pawapayResponse.error || pawapayResponse.error_message || 'Failed to create pawaPay payment');
      }

      // ✅ SUCCESS without redirect: Store and redirect to success page
      localStorage.setItem('paymentDetails', JSON.stringify({
        orderId: orderResult.orderId,
        paymentToken: pawapayResponse.transaction_id || pawapayResponse.payment_token,
        paymentId: pawapayResponse.payment_id,
        eventId: eventId,
        provider: 'pawapay',
        method: 'mobile_money',
        isGuest: true,
        guestToken: orderResult.token,
      }));

      // Fallback: redirect to success page if no payment URL
      const paymentId = pawapayResponse.payment_id;
      if (!paymentId) {
        throw new Error(tx('payment_id manquant dans la réponse pawaPay'));
      }
      const statusUrl = `${window.location.origin}/payment/${encodeURIComponent(
        paymentId
      )}?order_id=${encodeURIComponent(orderResult.orderId)}&provider=pawapay`;
      window.location.href = statusUrl;
      return;
    } catch (error: any) {
      console.error('Erreur de paiement invité:', error);
      toast.error(tx(error.message || '') || tx('Échec du traitement de la commande'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      <div className="bg-paper rounded-xl2 border border-line shadow-card p-5 md:p-6">
        <div className="mb-5">
          <p className="eyebrow !mb-1.5">{tx("Achat invité")}</p>
          <h2
            className="!text-[20px] md:!text-[22px] !leading-[1.15] text-ink font-bold tracking-tight !mb-0"
            style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
          >
            {tx("Vos informations & paiement")}
          </h2>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
          {/* Contact Information */}
          <div className="space-y-3.5">
            <p className="eyebrow !mb-0">{tx("Informations de contact")}</p>

            <div>
              <label
                htmlFor="guest-form-name"
                className={`block text-[12px] font-semibold mb-1.5 ${nameError ? 'text-red-700' : 'text-ink'}`}
              >
                {tx("Nom complet")}
              </label>
              <div className="relative">
                <User className={`absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 ${nameError ? 'text-red-500' : 'text-ink-mute'}`} />
                <input
                  id="guest-form-name"
                  ref={nameInputRef}
                  type="text"
                  value={formData.name}
                  onChange={(e) => {
                    setNameError(false);
                    setFormData({ ...formData, name: e.target.value });
                  }}
                  className={`w-full h-11 pl-10 pr-3.5 rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none transition-shadow ${
                    nameError
                      ? 'border-2 border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20'
                      : 'border border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                  }`}
                  required
                  aria-invalid={nameError}
                  aria-describedby={nameError ? 'guest-form-name-error' : undefined}
                />
              </div>
              {nameError && (
                <p id="guest-form-name-error" className="mt-1.5 text-[12px] font-semibold text-red-600">
                  {tx("Indiquez votre nom pour continuer.")}
                </p>
              )}
            </div>

            {paymentMethod === 'card' && (
            <div>
              <label className="block text-[12px] font-semibold text-ink mb-1.5">
                {tx("Adresse email")}
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-ink-mute" />
                <input
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className="w-full h-11 pl-10 pr-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                  required
                />
              </div>
            </div>
            )}

            <div>
              <label className="flex items-center justify-between text-[12px] font-semibold text-ink mb-1.5">
                <span>{tx("Numéro de téléphone")}</span>
                {paymentMethod === 'mobile_money' && (
                  <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-brand">
                    {tx("Utilisé pour le paiement")}
                  </span>
                )}
              </label>
              <div className="flex">
                <div
                  className="inline-flex items-center px-3.5 h-11 border border-line border-r-0 rounded-l-lg bg-cream text-[13px] font-bold text-ink tabular-nums select-none"
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                >
                  +226
                </div>
                <input
                  type="tel"
                  name="mm-payment-phone"
                  value={formData.phone}
                  onChange={(e) => {
                    setPhoneError(null);
                    setFormData({ ...formData, phone: e.target.value.replace(/[^\d\s]/g, '') });
                  }}
                  className="flex-1 min-w-0 h-11 px-3.5 border border-line rounded-r-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow tabular-nums"
                  placeholder={tx("XX XX XX XX")}
                  inputMode="tel"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                />
              </div>
              {phoneError && (
                <p role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{phoneError}</p>
              )}
              {!phoneError && paymentMethod === 'mobile_money' && orangePrefixWarning(formData.phone, '+226', formData.provider) && (
                <p role="status" className="mt-1.5 text-[12px] font-semibold text-amber-800">
                  {orangePrefixWarning(formData.phone, '+226', formData.provider)}
                </p>
              )}
            </div>
            
            {/* Pre-authorization code - Only show if backend requires it (PRE_AUTH_REQUIRED) */}
            <div className="hidden" id="pre-auth-field-guest">
              <label className="block text-[12px] font-semibold text-ink mb-1.5">
                {tx("Code d'autorisation (OTP)")} <span className="text-red-500">*</span>
              </label>
              <div className="mb-3 p-4 bg-brand-50 border border-brand/25 rounded-xl space-y-3">
                <p className="text-[13px] font-bold text-brand-800">
                  {tx("Code d'autorisation requis pour valider le paiement")}
                </p>
                <div className="bg-paper p-3 rounded-lg border border-brand/20">
                  <p className="text-[11px] text-brand-800 mb-2 font-medium uppercase tracking-[0.06em]">
                    {tx("Composez ce code sur votre téléphone")}
                  </p>
                  <code
                    className="block text-center text-[17px] font-bold text-ink bg-cream px-3 py-2 rounded border border-line tracking-[0.08em]"
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                  >
                    *144*4*6*{otpExampleAmount}#
                  </code>
                  <p className="text-[11px] text-ink-mute mt-2">
                    {tx("Entrez le code OTP reçu par SMS ci-dessous.")}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={formData.preAuthorisationCode}
                  onChange={(e) => {
                    setOtpError(null);
                    setFormData({ ...formData, preAuthorisationCode: otpFromUserInput(e.target.value) });
                  }}
                  onPaste={(e) => {
                    const text = e.clipboardData?.getData('text') ?? '';
                    e.preventDefault();
                    setOtpError(null);
                    setFormData({ ...formData, preAuthorisationCode: extractOtp(text) });
                  }}
                  className="flex-1 h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow tabular-nums"
                  placeholder={tx("Entrez le code OTP")}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  onKeyDown={(e) => {
                    if (!e.ctrlKey && !e.metaKey && !e.altKey && !isOtpDigitKey(e.key)) {
                      e.preventDefault();
                    }
                  }}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                  required
                />
                <button
                  type="button"
                  onClick={() => {
                    document.getElementById('pre-auth-field-guest')?.classList.add('hidden');
                    setFormData({ ...formData, preAuthorisationCode: '' });
                  }}
                  className="px-3.5 text-[13px] font-medium text-ink-mute hover:text-ink border border-line rounded-lg hover:border-brand/40 hover:bg-cream transition-colors"
                  title={tx("Réessayer sans OTP")}
                >
                  {tx("Annuler")}
                </button>
              </div>
              {otpError && (
                <p role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{otpError}</p>
              )}
            </div>
          </div>

          {/* Payment Method Selection */}
          <div className="space-y-3">
            <p className="eyebrow !mb-0">{tx("Méthode de paiement")}</p>

            {/* Unified 3-tile selector */}
            <div className="grid grid-cols-3 gap-3">

              {/* Orange Money */}
              <button
                type="button"
                onClick={() => { setPaymentMethod('mobile_money'); setFormData({ ...formData, provider: 'orange', preAuthorisationCode: '' }); }}
                className={`relative flex flex-col items-center gap-2 p-3 pt-4 pb-3 border-2 rounded-2xl transition-all ${
                  paymentMethod === 'mobile_money' && formData.provider === 'orange'
                    ? 'border-[#FF6600] bg-orange-50/60'
                    : 'border-line bg-paper hover:border-[#FF6600]/40 hover:bg-orange-50/30'
                }`}
              >
                <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-sm bg-[#1a1a2e] flex-shrink-0">
                  <img src="/orange-money-seeklogo.png" alt={tx("Orange Money")} className="w-full h-full object-cover" />
                </div>
                <span className={`text-[11px] font-bold leading-tight text-center ${
                  paymentMethod === 'mobile_money' && formData.provider === 'orange' ? 'text-[#FF6600]' : 'text-ink'
                }`}>{tx("Orange Money")}</span>
                {paymentMethod === 'mobile_money' && formData.provider === 'orange' && (
                  <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-[#FF6600] text-white">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
              </button>

              {/* Moov Money */}
              <button
                type="button"
                onClick={() => { setPaymentMethod('mobile_money'); setFormData({ ...formData, provider: 'moov', preAuthorisationCode: '' }); }}
                className={`relative flex flex-col items-center gap-2 p-3 pt-4 pb-3 border-2 rounded-2xl transition-all ${
                  paymentMethod === 'mobile_money' && formData.provider === 'moov'
                    ? 'border-[#0057A8] bg-sky-50/60'
                    : 'border-line bg-paper hover:border-[#0057A8]/40 hover:bg-sky-50/30'
                }`}
              >
                <div className="w-14 h-14 rounded-2xl shadow-sm flex-shrink-0 relative overflow-hidden flex flex-col items-center justify-center pb-1" style={{ backgroundColor: '#1060B0' }}>
                  <img src="/moov-money-transparent.png" alt="" className="w-10 object-contain flex-shrink-0" style={{ height: '26px' }} />
                  <div className="text-center leading-none mt-0.5">
                    <div className="text-white font-extrabold" style={{ fontSize: '9px' }}>{tx("Moov")}</div>
                    <div className="text-white/75 font-semibold" style={{ fontSize: '6px', letterSpacing: '0.5px' }}>{tx("Africa")}</div>
                  </div>
                </div>
                <span className={`text-[11px] font-bold leading-tight text-center ${
                  paymentMethod === 'mobile_money' && formData.provider === 'moov' ? 'text-[#0057A8]' : 'text-ink'
                }`}>{tx("Moov Money")}</span>
                {paymentMethod === 'mobile_money' && formData.provider === 'moov' && (
                  <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-[#0057A8] text-white">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
              </button>

              {/* Card */}
              <button
                type="button"
                onClick={() => setPaymentMethod('card')}
                className={`relative flex flex-col items-center gap-2 p-3 pt-4 pb-3 border-2 rounded-2xl transition-all ${
                  paymentMethod === 'card'
                    ? 'border-brand bg-brand-50/60'
                    : 'border-line bg-paper hover:border-brand/40 hover:bg-cream'
                }`}
              >
                <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-sm bg-white border border-gray-100 flex flex-col items-center justify-center gap-1 p-2 flex-shrink-0">
                  <img src="/visa.svg" alt={tx("Visa")} className="w-full object-contain" style={{ height: '22px' }} />
                  <img src="/mastercard.svg" alt={tx("Mastercard")} className="object-contain" style={{ height: '22px', width: '40px' }} />
                </div>
                <span className={`text-[11px] font-bold leading-tight text-center ${
                  paymentMethod === 'card' ? 'text-brand' : 'text-ink'
                }`}>{tx("Carte")}</span>
                {paymentMethod === 'card' && (
                  <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-brand text-white">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
              </button>

            </div>

            {/* Payment Details */}
            {paymentMethod === 'mobile_money' ? (
              <p className="text-[11px] text-ink-mute/85 leading-relaxed">
                {formData.provider === 'moov'
                  ? tx('Le paiement Moov Money utilisera le numéro renseigné plus haut. Aucun code requis.')
                  : tx('Le paiement Orange Money utilisera le numéro renseigné plus haut.')}
              </p>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="block text-[12px] font-semibold text-ink mb-1.5">
                    {tx("Numéro de carte")}
                  </label>
                  <input
                    type="text"
                    value={formData.cardNumber}
                    onChange={(e) => setFormData({ ...formData, cardNumber: e.target.value })}
                    className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                    placeholder="1234 5678 9012 3456"
                    required={paymentMethod === 'card'}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[12px] font-semibold text-ink mb-1.5">
                      {tx("Date d'expiration")}
                    </label>
                    <input
                      type="text"
                      value={formData.expiryDate}
                      onChange={(e) => setFormData({ ...formData, expiryDate: e.target.value })}
                      className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                      placeholder={tx("MM/AA")}
                      required={paymentMethod === 'card'}
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold text-ink mb-1.5">
                      {tx("CVV")}
                    </label>
                    <input
                      type="text"
                      value={formData.cvv}
                      onChange={(e) => setFormData({ ...formData, cvv: e.target.value })}
                      className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                      placeholder="123"
                      required={paymentMethod === 'card'}
                    />
                  </div>
                </div>

                {/* Cardholder Information */}
                <div>
                  <label className="block text-[12px] font-semibold text-ink mb-1.5">
                    {tx("Nom du titulaire de la carte")}
                  </label>
                  <input
                    type="text"
                    value={formData.cardholderName}
                    onChange={(e) => setFormData({ ...formData, cardholderName: e.target.value })}
                    className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                    placeholder={tx("Laisser vide pour utiliser le nom ci-dessus")}
                  />
                  <p className="text-[11px] text-ink-mute mt-1.5 leading-relaxed">
                    {tx("Si différent du nom du compte, entrez le nom tel qu'il apparaît sur la carte.")}
                  </p>
                </div>

                {/* Billing Address Section */}
                <div className="border-t border-line pt-4">
                  <p className="eyebrow !mb-1.5">{tx("Adresse de facturation (optionnel)")}</p>
                  <p className="text-[12px] text-ink-mute mb-4 leading-relaxed">
                    {tx("Certaines banques requièrent l'adresse de facturation pour la vérification.")}
                  </p>
                  
                  <div className="space-y-4">
                    <div>
                      <label className="block text-[12px] font-semibold text-ink mb-1.5">
                        {tx("Adresse")}
                      </label>
                      <input
                        type="text"
                        value={formData.billingAddress}
                        onChange={(e) => setFormData({ ...formData, billingAddress: e.target.value })}
                        className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                        placeholder={tx("123 Rue de la Paix")}
                      />
                    </div>
                    
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[12px] font-semibold text-ink mb-1.5">
                          {tx("Ville")}
                        </label>
                        <input
                          type="text"
                          value={formData.billingCity}
                          onChange={(e) => setFormData({ ...formData, billingCity: e.target.value })}
                          className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                          placeholder={tx("Ouagadougou")}
                        />
                      </div>
                      
                      <div>
                        <label className="block text-[12px] font-semibold text-ink mb-1.5">
                          {tx("Pays")}
                        </label>
                        <select
                          value={formData.billingCountry}
                          onChange={(e) => setFormData({ ...formData, billingCountry: e.target.value })}
                          className="w-full h-11 px-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/15 transition-shadow"
                        >
                          <option value="">{tx("Sélectionner un pays")}</option>
                          <option value="BF">{tx("Burkina Faso")}</option>
                          <option value="CI">{tx("Côte d'Ivoire")}</option>
                          <option value="GH">{tx("Ghana")}</option>
                          <option value="ML">{tx("Mali")}</option>
                          <option value="NE">{tx("Niger")}</option>
                          <option value="SN">{tx("Sénégal")}</option>
                          <option value="TG">{tx("Togo")}</option>
                          <option value="NG">{tx("Nigeria")}</option>
                          <option value="KE">{tx("Kenya")}</option>
                          <option value="ZA">{tx("Afrique du Sud")}</option>
                          <option value="FR">{tx("France")}</option>
                          <option value="US">{tx("États-Unis")}</option>
                          <option value="CA">{tx("Canada")}</option>
                          <option value="GB">{tx("Royaume-Uni")}</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-line pt-4 space-y-1.5">
            <div className="flex justify-between text-[13px] text-ink-mute">
              <span>{tx("Sous-total")}</span>
              <span className="tabular-nums text-ink">{formatCheckoutPrice(totalAmount, currency)}</span>
            </div>
            {addonTotal > 0 && (
              <div className="flex justify-between text-[13px] text-ink-mute">
                <span>{tx("Options & services")}</span>
                <span className="tabular-nums text-brand font-semibold">+{formatCheckoutPrice(addonTotal, currency)}</span>
              </div>
            )}
            <div className="flex justify-between items-baseline pt-2 mt-1 border-t border-line">
              <span className="text-[14px] font-bold text-ink">{tx("Total")}</span>
              <span
                className="text-[20px] font-bold text-ink tabular-nums tracking-tight"
                style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
              >
                {formatCheckoutPrice(buyerPayableTotal(totalAmount, addonTotal), currency)}
              </span>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 h-12 px-4 bg-brand text-paper rounded-lg text-[14px] font-bold hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all active:scale-[0.985] shadow-card"
          >
            {submitting ? (
              <>
                <Loader className="h-5 w-5 animate-spin" />
                <span>{tx("Traitement en cours…")}</span>
              </>
            ) : (
              <>
                <span>{tx("Payer")}</span>
                <span className="tabular-nums">{formatCheckoutPrice(buyerPayableTotal(totalAmount, addonTotal), currency)}</span>
                <span aria-hidden>→</span>
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}