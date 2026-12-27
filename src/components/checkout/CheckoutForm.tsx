import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { CreditCard, Wallet, AlertCircle, Loader, Plus, Check, Smartphone, Gift, Ticket, Mail, User, Phone, Lock, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { orderService } from '../../services/orderService';
import { paymentMethodService } from '../../services/paymentMethodService';
import { SavedPaymentMethod } from '../../types/payment';
import { clearCartForEvent } from '../../utils/cartUtils';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase-client';
import { fetchSeancePrices } from '../../services/cinemaService';
import { useFeeCalculation } from '../../hooks/useFeeCalculation';
import StripeElementsProvider from './StripeElementsProvider';
import StripePaymentForm from './StripePaymentForm';
import { orderDateFields, type LineAllocation } from '../../utils/lineAllocations';
import { stripePaymentService, FXQuote } from '../../services/stripePaymentService';
import { pawapayService } from '../../services/pawapayService';
import { formatCheckoutPrice } from '../../utils/formatters';
import {
  mobileMoneyAvailableForCurrency,
  normalizeCurrencyCode,
  isExplicitXof,
  roundMoneyForCurrency,
} from '../../utils/currencyAmount';
import { persistGuestWallet, realGuestEmail, resolveGuestEmail, resolveGuestName } from '../../services/guestTicketService';
import CountryCodeSelector from '../CountryCodeSelector';
import { isValidPhone, normalizePhone } from '../../utils/phoneValidation';
import { burkinaPhoneValidationMessage, isBurkinaDialCode, isBurkinaLocalNumber, orangePrefixWarning } from '../../utils/burkinaMobileMoney';
import { LockSimple, WarningCircle, WhatsappLogo, CopySimple, PhoneCall } from '@phosphor-icons/react';
import { extractOtp, otpFromUserInput, isOtpDigitKey, otpValidationMessage, orangeUssdCode, describeMobileMoneyError, type MobileMoneyError } from '../../utils/orangeMoneyOtp';
import { trackCheckoutEvent } from '../../lib/checkoutAnalytics';
import { rememberMetaOrder, trackInitiateCheckout } from '../../lib/metaPixel';
import { consumeAttributionOnPaidOrder } from '../../utils/referralStorage';
import { recordWhatsAppOptIn } from '../../services/whatsappOptInService';
import WhatsAppOptIn from './WhatsAppOptIn';
import WhatsAppMarketingOptIn from './WhatsAppMarketingOptIn';
import { recordWhatsAppMarketingOptIn } from '../../services/whatsappMarketingService';
import { fetchEffectivePrices } from '../../services/effectivePriceService';
import { isAuthRecoveryError, isSessionExpiredError } from '../../lib/sessionLifecycle';
import { useTx } from '../../context/TranslationContext';

const DEFAULT_DIAL_CODE = '+226';

/** Temba support line on WhatsApp (same link as the footer and the Support page). */
const SUPPORT_WHATSAPP = 'https://wa.me/22674750815';

/** A real inbox. Phone-only accounts use `<digits>@temba.temp` and are not an inbox. */
function isRealInbox(email?: string | null) {
  const text = (email || '').trim().toLowerCase();
  return text.includes('@') && !text.endsWith('@temba.temp');
}

/** Combine selected dial code + local digits. Defaults to Burkina (+226). */
function toInternationalPhone(raw: string, countryCode: string = DEFAULT_DIAL_CODE): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const ccDigits = (countryCode || DEFAULT_DIAL_CODE).replace(/\D/g, '') || '226';
  if ((raw || '').trim().startsWith('+')) return normalizePhone(raw, ccDigits);
  if (digits.startsWith(ccDigits) && digits.length >= ccDigits.length + 7) {
    return `+${digits}`;
  }
  return normalizePhone(`${countryCode}${digits}`, ccDigits);
}

interface CheckoutFormProps {
  tickets: { [key: string]: number };
  totalAmount: number;
  currency: string;
  eventId: string;
  eventDateId?: string | null;
  /** Multi-date purchase lines; only set when the order has several dates. */
  lineAllocations?: LineAllocation[] | null;
  /** Extra amount from venue service add-ons selected on the checkout page */
  addonTotal?: number;
  onSuccess: (orderId: string) => void;
  onCreateAccount?: () => void;
}

export default function CheckoutForm({ 
  tickets, 
  totalAmount, 
  currency, 
  eventId,
  eventDateId: eventDateIdProp,
  lineAllocations: lineAllocationsProp = null,
  addonTotal = 0,
  onSuccess,
  onCreateAccount,
}: CheckoutFormProps) {
  const tx = useTx();
  const { user, profile, login, sessionExpired } = useAuth();
  // Single date: event_date_id as before. Several dates: event_date_id null + line_allocations.
  const { event_date_id: eventDateId, line_allocations: lineAllocations } = orderDateFields(eventDateIdProp, lineAllocationsProp);
  const multiDateOrder = Boolean(lineAllocations && lineAllocations.length);
  // Conversion-first: an expired session must never block a purchase.
  const isGuestCheckout = !user || sessionExpired;
  const [identityMode, setIdentityMode] = useState<'guest' | 'account'>('guest');
  const [loginMethod, setLoginMethod] = useState<'phone' | 'email'>('phone');
  const [loginCountryCode, setLoginCountryCode] = useState('+226');
  const [loginId, setLoginId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const awaitingLogin = isGuestCheckout && identityMode === 'account';

  const [phoneCountryCode, setPhoneCountryCode] = useState(DEFAULT_DIAL_CODE);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  // Marketing consent: separate from the automatic ticket message, unchecked until the buyer ticks it.
  const [marketingOptIn, setMarketingOptIn] = useState(true);
  const [emailError, setEmailError] = useState<string | null>(null);
  // Mobile Money is XOF only. USD (and other non-XOF) events are card only.
  const mobileMoneyAvailable = mobileMoneyAvailableForCurrency(currency);
  const chargeCurrency = normalizeCurrencyCode(currency) || 'XOF';
  // Card-only checkout: a currency is set and it is not XOF (USD, EUR, ...).
  const isNativeCurrencyCheckout = !mobileMoneyAvailable;
  // FX quote only for explicit XOF, exactly as before.
  const usesXofFxQuote = isExplicitXof(currency);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'mobile_money'>(mobileMoneyAvailable ? 'mobile_money' : 'card');
  const [isProcessing, setIsProcessing] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [payError, setPayError] = useState<MobileMoneyError | null>(null);
  const [savedMethods, setSavedMethods] = useState<SavedPaymentMethod[]>([]);
  const [selectedSavedMethod, setSelectedSavedMethod] = useState<string | null>(null);
  const [useNewMethod, setUseNewMethod] = useState(false);
  const [loadingSavedMethods, setLoadingSavedMethods] = useState(!isGuestCheckout);
  
  // Stripe payment state
  const [fxQuote, setFxQuote] = useState<FXQuote | null>(null);
  const [loadingFxQuote, setLoadingFxQuote] = useState(false);
  const [stripePaymentId, setStripePaymentId] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    provider: 'orange',
    phone: '',
    preAuthorisationCode: '', // OTP code for Orange Money (required for ORANGE_BFA)
    cardNumber: '',
    expiryDate: '',
    cvv: '',
    cardholderName: '',
    billingAddress: '',
    billingCity: '',
    billingCountry: '',
    saveMethod: false
  });
  const waNumber = formData.phone.replace(/\D/g, '').length >= 6 ? toInternationalPhone(formData.phone, phoneCountryCode) : '';
  // Same order as paid delivery: a real profiles.email wins, otherwise the login email.
  const signedInInbox = isRealInbox(profile?.email) ? profile.email : user?.email;
  const showWhatsAppTicketNotice = waNumber !== '' && !isRealInbox(isGuestCheckout ? formData.email : signedInInbox);
  const selections = useMemo(() => Object.entries(tickets).map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity: Number(quantity), price: 0 })), [tickets]);

  // Fetch prices for selections. The first render is all zeros, so Meta waits for prices (not fees).
  const [pricedSelections, setPricedSelections] = useState(selections);
  const [pricesReady, setPricesReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const loadPrices = async () => {
      setPricesReady(false);
      const ids = Object.keys(tickets);
      if (ids.length === 0) {
        if (!cancelled) setPricedSelections([]);
        return;
      }
      const [{ data }, seancePrices, live] = await Promise.all([
        supabase.from('ticket_types').select('id, price').in('id', ids),
        // Cinema: price of the chosen séance when the organizer set one (single-date orders).
        fetchSeancePrices(multiDateOrder ? null : eventDateId),
        fetchEffectivePrices(ids, null),
      ]);
      if (cancelled) return;
      const map = new Map((data || []).map((t: any) => [t.id, Number(t.price || 0)]));
      // Server price (presale tier) replaces the regular price; the séance price still wins after.
      live.forEach((effective, id) => map.set(id, effective.price));
      seancePrices.forEach((price, id) => map.set(id, price));
      setPricedSelections(Object.entries(tickets).map(([id, q]) => ({ ticket_type_id: id, quantity: Number(q), price: map.get(id) || 0 })));
      setPricesReady(true);
    };
    loadPrices();
    return () => { cancelled = true; };
  }, [tickets, eventDateId, multiDateOrder]);

  const { fees } = useFeeCalculation(eventId, pricedSelections);
  const subtotal = pricedSelections.reduce((s, it) => s + it.price * it.quantity, 0);
  const buyerFees = fees.total_buyer_fees || 0;
  // XOF: unchanged (whole FCFA are rounded where the amount is sent/displayed, as before).
  // USD/EUR/...: keep cents (e.g. 19.99 stays 19.99).
  const rawGrandTotal = subtotal + buyerFees + addonTotal;
  const grandTotal = isNativeCurrencyCheckout ? roundMoneyForCurrency(rawGrandTotal, chargeCurrency) : rawGrandTotal;

  // Detect if this is a FREE order (all tickets are free)
  const isFreeOrder = grandTotal === 0 && subtotal === 0;

  const noteMetaOrder = (orderId?: string | null) => {
    if (!orderId) return;
    const numItems = Object.values(tickets).reduce((sum, qty) => sum + Number(qty || 0), 0);
    rememberMetaOrder({
      orderId,
      eventId,
      value: grandTotal,
      currency,
      numItems,
      contentIds: Object.entries(tickets).filter(([, qty]) => Number(qty) > 0).map(([id]) => id),
    });
  };

  // InitiateCheckout as soon as ticket prices are known. It used to wait for the fee hook to
  // report a load, which never happened on some events, so Meta never got the event.
  // Buyers pay no fees, so the ticket subtotal (plus add-ons) is the checkout value.
  const checkoutTracked = useRef(false);
  useEffect(() => {
    if (checkoutTracked.current || !pricesReady) return;
    const numItems = Object.values(tickets).reduce((sum, qty) => sum + Number(qty || 0), 0);
    if (!eventId || numItems <= 0) return;
    trackInitiateCheckout({
      eventId,
      value: subtotal + addonTotal,
      currency: currency || 'XOF',
      numItems,
      contentIds: Object.entries(tickets).filter(([, qty]) => Number(qty) > 0).map(([id]) => id),
    });
    checkoutTracked.current = true;
    trackCheckoutEvent('checkout_started', {
      event_id: eventId,
      amount: Math.round(subtotal + addonTotal),
      currency: currency || 'XOF',
    });
  }, [pricesReady, eventId, subtotal, addonTotal, currency, tickets]);

  // Format account display for better presentation
  const formatAccountDisplay = (method: SavedPaymentMethod) => {
    if (method.method_type === 'mobile_money') {
      return method.account_number;
    } else {
      // For credit cards, show in format: •••• •••• •••• 1234
      const cleanNumber = method.account_number.replace(/\D/g, '');
      if (cleanNumber.length >= 4) {
        const lastFour = cleanNumber.slice(-4);
        return `•••• •••• •••• ${lastFour}`;
      }
      return method.account_number;
    }
  };

  // Card-only currencies can never sit on Mobile Money (e.g. currency prop arriving late).
  useEffect(() => {
    if (!mobileMoneyAvailable && paymentMethod !== 'card') setPaymentMethod('card');
  }, [mobileMoneyAvailable, paymentMethod]);

  // Load saved payment methods on component mount
  useEffect(() => {
    const loadSavedMethods = async () => {
      if (!user) {
        setLoadingSavedMethods(false);
        return;
      }

      try {
        const methods = await paymentMethodService.getSavedPaymentMethods();
        
        // TEMPORARILY: Filter out mobile money methods (only show card methods)
        const cardMethods = methods.filter(method => method.method_type !== 'mobile_money');
        setSavedMethods(cardMethods);
        
        // Auto-select default card method if available
        const defaultMethod = cardMethods.find(method => method.is_default);
        const firstCardMethod = cardMethods[0];
        
        if (defaultMethod && !useNewMethod) {
          setSelectedSavedMethod(defaultMethod.id);
          setPaymentMethod('card');
        } else if (firstCardMethod && !useNewMethod) {
          // Select first card method if available
          setSelectedSavedMethod(firstCardMethod.id);
          setPaymentMethod('card');
        } else {
          // No saved card methods — leave default (Orange Money) selected
          setUseNewMethod(true);
          if (!mobileMoneyAvailable) setPaymentMethod('card');
        }
      } catch (error) {
        console.error('Error loading saved payment methods:', error);
        setUseNewMethod(true);
      } finally {
        setLoadingSavedMethods(false);
      }
    };

    loadSavedMethods();
  }, [user, useNewMethod]);

  // Fetch FX quote when card payment is selected and we have a total amount
  useEffect(() => {
    const fetchFXQuote = async () => {
      console.log('🔍 FX Quote check:', { paymentMethod, grandTotal, currency });
      
      if (paymentMethod === 'card' && grandTotal > 0 && usesXofFxQuote) {
        console.log('✅ Fetching FX quote for card payment...');
        setLoadingFxQuote(true);
        try {
          // Convert grandTotal to minor units (XOF is zero-decimal, so we don't multiply by 100)
          // For XOF: 15750 XOF = 15750 minor units (no cents)
          const xofAmountMinor = Math.round(grandTotal);
          console.log('💱 Requesting FX quote for:', xofAmountMinor, 'XOF');
          const quote = await stripePaymentService.getFXQuote(xofAmountMinor);
          setFxQuote(quote);
          console.log('✅ FX Quote fetched successfully:', quote);
        } catch (error: any) {
          console.error('❌ Failed to fetch FX quote:', error);
          toast(tx('Taux de change indisponible pour le moment. Vous pouvez continuer le paiement.'), {
            icon: 'ℹ️',
          });
        } finally {
          setLoadingFxQuote(false);
        }
      } else {
        console.log('⏭️ Skipping FX quote:', { 
          isCard: paymentMethod === 'card',
          hasAmount: grandTotal > 0,
          isXOF: currency === 'XOF'
        });
        setFxQuote(null);
      }
    };

    fetchFXQuote();
  }, [paymentMethod, grandTotal, currency, usesXofFxQuote]);

  // Card: the order exists before the card is confirmed, so the delivery number is saved first
  // and finalize-order can use it even when the webhook is fast. Never blocks the payment.
  const handleStripeOrderCreated = async (orderId: string, guestToken?: string | null) => {
    await recordWhatsAppOptIn({ orderId, optIn: waNumber !== '', phone: waNumber, guestToken });
    await recordWhatsAppMarketingOptIn({ orderId, optIn: marketingOptIn && waNumber !== '', phone: waNumber, guestToken });
  };

  // Handle Stripe payment success
  const handleStripePaymentSuccess = async (
    paymentId: string,
    orderId: string,
    paymentToken: string,
    guestToken?: string | null
  ) => {
    consumeAttributionOnPaidOrder();
    console.log('🎉 [CHECKOUT] Stripe payment success handler called');
    console.log('Parameters:', { paymentId, orderId, paymentToken, guestToken });
    
    try {
      setIsProcessing(true);
      noteMetaOrder(orderId);

      if (isGuestCheckout && guestToken && orderId) {
        persistGuestWallet({
          token: guestToken,
          orderId,
          email: realGuestEmail(formData.email),
          phone: formData.phone ? toInternationalPhone(formData.phone, phoneCountryCode) : undefined,
        });
      }
      
      const paymentDetails = {
        orderId,
        paymentToken,
        eventId,
        method: 'credit_card',
        provider: 'stripe',
        saveMethod: false,
        isGuest: isGuestCheckout,
        guestToken: guestToken || undefined,
      };
      
      console.log('💾 [CHECKOUT] Storing payment details in localStorage:', paymentDetails);
      localStorage.setItem('paymentDetails', JSON.stringify(paymentDetails));

      // Redirect to unified payment status page (webhook + realtime source of truth)
      const statusUrl = `${window.location.origin}/payment/${encodeURIComponent(
        paymentId
      )}?order_id=${encodeURIComponent(orderId)}&provider=stripe`;
      console.log('🔄 [CHECKOUT] Redirecting to:', statusUrl);
      window.location.href = statusUrl;
      
    } catch (error: any) {
      console.error('❌ [CHECKOUT] Error handling Stripe payment success:', error);
      toast.error(tx('Erreur lors du traitement du paiement'));
      setIsProcessing(false);
    }
  };

  // Handle Stripe payment error
  const handleStripePaymentError = (error: string) => {
    console.error('❌ [CHECKOUT] Stripe payment error handler called');
    console.error('Error:', error);
    toast.error(error);
  };

  // Handle FREE ticket reservation (no payment needed)
  const handleFreeReservation = async () => {
    console.log('🎫 [FREE] Starting free ticket reservation...');
    
    if (isProcessing) {
      console.warn('⚠️ [FREE] Already processing, ignoring');
      return;
    }
    
    if (!user) {
      console.error('❌ [FREE] No user');
      toast.error(tx('Veuillez vous connecter pour continuer'));
      return;
    }

    try {
      setIsProcessing(true);
      
      // Create order with FREE_TICKET payment method
      const result = await orderService.createFreeOrder({
        eventId,
        ticketQuantities: tickets,
        eventDateId,
        lineAllocations
      });

      if (!result.success || !result.orderId) {
        throw new Error(result.error || tx('Échec de la création de la commande'));
      }

      console.log('✅ [FREE] Order created:', result.orderId);
      noteMetaOrder(result.orderId);

      // Clear cart after successful reservation
      const cleared = clearCartForEvent(eventId, 'CheckoutForm-Free');
      if (cleared) {
        console.log('🛒 [FREE] Cart cleared');
      }

      // Show success message
      toast.success(tx('Réservation confirmée. Vos billets sont prêts.'));

      // Redirect to confirmation page
      onSuccess(result.orderId);
      
    } catch (error: any) {
      console.error('❌ [FREE] Reservation error:', error);
      if (isSessionExpiredError(error) || isAuthRecoveryError(error)) {
        toast(tx('Votre session a expiré. Achat possible sans compte.'));
      } else {
        toast.error(tx(error.message || '') || tx('Échec de la réservation'));
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const focusField = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => el.focus(), 250);
    }
  };

  const validateForm = (): boolean => {
    if (isGuestCheckout) {
      setNameError(false);
      if (paymentMethod === 'card') {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const emailTyped = formData.email.trim();
        if (emailTyped && !emailRegex.test(emailTyped)) {
          toast.error(tx('Veuillez entrer une adresse email valide'));
          setEmailError(tx('Adresse email invalide. Vérifiez-la.'));
          focusField('guest-checkout-email');
          return false;
        }
        const phoneOk = isBurkinaDialCode(phoneCountryCode)
          ? isBurkinaLocalNumber(formData.phone, phoneCountryCode)
          : isValidPhone(toInternationalPhone(formData.phone, phoneCountryCode));
        const emailOk = emailRegex.test(emailTyped);
        if (formData.phone.trim() && isBurkinaDialCode(phoneCountryCode) && !phoneOk) {
          const cardPhoneError = burkinaPhoneValidationMessage(formData.phone, phoneCountryCode);
          toast.error(cardPhoneError || tx('Veuillez entrer un numéro de téléphone valide'));
          setPhoneError(cardPhoneError);
          focusField('guest-checkout-phone');
          return false;
        }
        if (!emailOk && !phoneOk) {
          toast.error(tx('Pour la carte, entrez un e-mail ou un numéro de téléphone'));
          setEmailError(tx('Entrez un e-mail ou un numéro de téléphone.'));
          focusField('guest-checkout-email');
          return false;
        }
      }
    }

    // If using a saved payment method, no validation needed
    if (selectedSavedMethod && !useNewMethod) {
      return true;
    }

    // Validate new payment method
    if (paymentMethod === 'mobile_money') {
      console.log('🔍 [VALIDATE] Mobile money validation:', {
        provider: formData.provider,
        phone: formData.phone,
        hasProvider: !!formData.provider,
        hasPhone: !!formData.phone
      });
      
      if (!formData.provider) {
        console.error('❌ [VALIDATE] Missing provider');
        toast.error(tx('Veuillez sélectionner un fournisseur de paiement'));
        return false;
      }
      if (!formData.phone) {
        console.error('❌ [VALIDATE] Missing phone');
        toast.error(tx('Veuillez entrer votre numéro de téléphone'));
        setPhoneError(tx('Entrez votre numéro.'));
        focusField('checkout-mm-phone');
        return false;
      }
      const fullPhone = toInternationalPhone(formData.phone, phoneCountryCode);
      const burkinaPhoneError = isBurkinaDialCode(phoneCountryCode)
        ? burkinaPhoneValidationMessage(formData.phone, phoneCountryCode)
        : null;
      if (burkinaPhoneError) {
        console.error('❌ [VALIDATE] Burkina phone length:', formData.phone);
        toast.error(burkinaPhoneError);
        setPhoneError(burkinaPhoneError);
        focusField('checkout-mm-phone');
        return false;
      }
      if (!isValidPhone(fullPhone)) {
        console.error('❌ [VALIDATE] Invalid phone format:', fullPhone);
        toast.error(tx('Veuillez entrer un numéro de téléphone valide'));
        setPhoneError(tx('Numéro invalide. Vérifiez-le.'));
        focusField('checkout-mm-phone');
        return false;
      }
      console.log('✅ [VALIDATE] Phone format valid');
      // Orange Money needs the 6-digit code from *144*4*6*…# before anything is sent.
      if (formData.provider === 'orange') {
        const otpMessage = otpValidationMessage(extractOtp(formData.preAuthorisationCode) || formData.preAuthorisationCode);
        if (otpMessage) {
          setOtpError(otpMessage);
          trackCheckoutEvent('payment_otp_invalid', { provider: 'orange', reason: formData.preAuthorisationCode ? 'wrong_length' : 'empty' });
          focusField('checkout-otp');
          return false;
        }
      }
    } else {
      if (!formData.cardNumber || !formData.expiryDate || !formData.cvv || !formData.cardholderName) {
        toast.error(tx('Veuillez entrer tous les détails de la carte'));
        return false;
      }
      // Validate card number format (basic check)
      const cardNumberRegex = /^[0-9]{16}$/;
      if (!cardNumberRegex.test(formData.cardNumber.replace(/\s+/g, ''))) {
        toast.error(tx('Veuillez entrer un numéro de carte valide'));
        return false;
      }
      // Validate expiry date format (MM/YY)
      const expiryRegex = /^(0[1-9]|1[0-2])\/([0-9]{2})$/;
      if (!expiryRegex.test(formData.expiryDate)) {
        toast.error(tx('Veuillez entrer une date d\'expiration valide (MM/AA)'));
        return false;
      }
      // Validate CVV format
      const cvvRegex = /^[0-9]{3,4}$/;
      if (!cvvRegex.test(formData.cvv)) {
        toast.error(tx('Veuillez entrer un CVV valide'));
        return false;
      }
      // Validate cardholder name
      if (formData.cardholderName.trim().length < 2) {
        toast.error(tx('Veuillez entrer le nom du titulaire de la carte'));
        return false;
      }
    }
    return true;
  };

  const handleCheckoutLogin = async (e: React.MouseEvent) => {
    e.preventDefault();
    const identifier =
      loginMethod === 'phone'
        ? `${loginCountryCode}${loginId.replace(/\s/g, '')}`
        : loginId.trim();
    if (loginMethod === 'phone' && !isValidPhone(identifier)) {
      toast.error(tx('Numéro invalide'));
      return;
    }
    if (loginMethod === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
      toast.error("Format d'email invalide");
      return;
    }
    if (!loginPassword) {
      toast.error(tx('Entrez votre mot de passe'));
      return;
    }
    setLoginBusy(true);
    try {
      await login(identifier, loginPassword);
      toast.success(tx('Connecté. Finalisez le paiement.'));
    } catch (err: any) {
      toast.error(err.message || 'Connexion impossible');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    console.log('🔵 [FORM] Submit triggered', { 
      paymentMethod, 
      isProcessing,
      provider: formData.provider,
      phone: formData.phone,
      user: !!user,
      timestamp: new Date().toISOString()
    });
    
    if (isProcessing) {
      console.warn('⚠️ [FORM] Already processing, ignoring submit');
      return;
    }

    const validationResult = validateForm();
    console.log('🔍 [FORM] Validation result:', validationResult);
    if (!validationResult) {
      console.error('❌ [FORM] Validation failed');
      return;
    }
    
    console.log('✅ [FORM] Validation passed, starting payment...');

    setPayError(null);
    setOtpError(null);
    const trackedProvider = paymentMethod === 'mobile_money' ? (formData.provider || 'mobile_money') : 'card';
    trackCheckoutEvent('payment_submitted', {
      event_id: eventId,
      method: paymentMethod,
      provider: trackedProvider,
      amount: isNativeCurrencyCheckout ? grandTotal : Math.round(grandTotal),
      currency: currency || 'XOF',
    });

    try {
      setIsProcessing(true);
      
      // Get payment details from saved method or form
      let paymentDetails;
      let actualPaymentMethod;
      
      if (selectedSavedMethod && !useNewMethod) {
        const savedMethod = savedMethods.find(m => m.id === selectedSavedMethod);
        if (!savedMethod) {
          throw new Error(tx('Méthode de paiement sauvegardée non trouvée'));
        }
        
        actualPaymentMethod = savedMethod.method_type === 'mobile_money' ? 'MOBILE_MONEY' : 'CARD';
        paymentDetails = savedMethod.method_type === 'mobile_money' ? {
          provider: savedMethod.provider,
          phone: toInternationalPhone(savedMethod.account_number)
        } : {
          cardNumber: savedMethod.account_number,
          expiryDate: '12/25', // Placeholder for saved cards
          cvv: '123', // Placeholder for saved cards
          cardholderName: savedMethod.account_name || 'Card Holder'
        };
      } else {
        actualPaymentMethod = paymentMethod === 'mobile_money' ? 'MOBILE_MONEY' : 'CARD';
        paymentDetails = paymentMethod === 'mobile_money' ? {
          provider: formData.provider,
          phone: toInternationalPhone(formData.phone, phoneCountryCode),
          preAuthorisationCode: formData.preAuthorisationCode
            ? extractOtp(formData.preAuthorisationCode)
            : formData.preAuthorisationCode // Include OTP if provided
        } : {
          cardNumber: formData.cardNumber,
          expiryDate: formData.expiryDate,
          cvv: formData.cvv,
          cardholderName: formData.cardholderName,
          billingAddress: formData.billingAddress,
          billingCity: formData.billingCity,
          billingCountry: formData.billingCountry
        };
      }
      
      // ═══════════════════════════════════════════════════════
      // ✅ STRIPE CODE PATH - UNTOUCHED (Card payments)
      // ═══════════════════════════════════════════════════════
      if (actualPaymentMethod === 'CARD') {
        if (isGuestCheckout) {
          const result: any = await orderService.createGuestOrder({
            email: formData.email.trim(),
            name: resolveGuestName(formData.name),
            phone: toInternationalPhone(formData.phone, phoneCountryCode),
            eventId,
            ticketQuantities: tickets,
            eventDateId,
            lineAllocations,
            paymentMethod: actualPaymentMethod,
            paymentDetails
          });

          if (result.orderId) noteMetaOrder(result.orderId);
          await recordWhatsAppOptIn({
            orderId: result.orderId,
            optIn: waNumber !== '',
            phone: waNumber,
            guestToken: result.token,
          });
          await recordWhatsAppMarketingOptIn({
            orderId: result.orderId,
            optIn: marketingOptIn && waNumber !== '',
            phone: waNumber,
            guestToken: result.token,
          });

          if (result.orderId && result.token) {
            persistGuestWallet({
              token: result.token,
              orderId: result.orderId,
              phone: toInternationalPhone(formData.phone, phoneCountryCode),
              email: realGuestEmail(formData.email),
            });
          }

          if (result.success && result.paymentUrl) {
            localStorage.setItem('paymentDetails', JSON.stringify({
              orderId: result.orderId,
              paymentToken: result.paymentToken,
              eventId,
              method: 'credit_card',
              isGuest: true,
              guestToken: result.token,
            }));
            window.location.href = result.paymentUrl;
          } else if (result.orderId) {
            clearCartForEvent(eventId, 'CheckoutForm');
            onSuccess(result.orderId);
            toast.success(tx('Commande créée avec succès !'));
          } else {
            throw new Error(tx('Aucun ID de commande retourné'));
          }
          return;
        }

        // Card payments continue using existing Stripe flow through orderService
        const result = await orderService.createOrder({
          eventId,
          ticketQuantities: tickets,
          paymentMethod: actualPaymentMethod,
          paymentDetails,
          eventDateId,
          lineAllocations
        });

        if (result.orderId) noteMetaOrder(result.orderId);

        if (result.success && result.paymentUrl) {
          // Stripe may return paymentUrl for redirects (if needed)
          // Store payment details for saving after successful payment
          const shouldSave = useNewMethod && formData.saveMethod;
          const paymentDetailsForStorage = {
            method: 'credit_card',
            saveMethod: shouldSave,
            cardNumber: paymentDetails.cardNumber,
            cardholderName: paymentDetails.cardholderName || user?.email?.split('@')[0] || 'Card Holder'
          };

          localStorage.setItem('paymentDetails', JSON.stringify({
            orderId: result.orderId,
            paymentToken: result.paymentToken,
            eventId: eventId,
            ...paymentDetailsForStorage
          }));

          // Stripe typically uses in-page forms, but handle redirect if provided
          if (result.paymentUrl) {
            window.location.href = result.paymentUrl;
          }
        } else if (result.orderId) {
          // Clear cart after successful order creation
          const cleared = clearCartForEvent(eventId, 'CheckoutForm');
          if (cleared) {
            toast.success(tx('🛒 Panier vidé après commande créée'));
          }
          
          // Fallback to success page
          onSuccess(result.orderId);
          toast.success(tx('Commande créée avec succès !'));
        } else {
          throw new Error(tx('Aucun ID de commande retourné'));
        }
        return; // Exit early for card payments
      }

      // ═══════════════════════════════════════════════════════
      // ⚠️ MOBILE MONEY CODE PATH - NOW USES PAWAPAY
      // ═══════════════════════════════════════════════════════
      let orderResult: any;
      let guestToken: string | undefined;

      if (isGuestCheckout) {
        orderResult = await orderService.createGuestOrder({
          email: '',
          name: resolveGuestName(formData.name),
          phone: toInternationalPhone(formData.phone, phoneCountryCode),
          eventId,
          ticketQuantities: tickets,
          eventDateId,
          lineAllocations,
          paymentMethod: actualPaymentMethod,
          paymentDetails
        });
        guestToken = orderResult.token;
        if (orderResult.orderId && guestToken) {
          persistGuestWallet({
            token: guestToken,
            orderId: orderResult.orderId,
            phone: toInternationalPhone(formData.phone, phoneCountryCode),
          });
        }
      } else {
        orderResult = await orderService.createOrder({
          eventId,
          ticketQuantities: tickets,
          paymentMethod: actualPaymentMethod,
          paymentDetails,
          eventDateId,
          lineAllocations
        });
      }

      if (!orderResult.success || !orderResult.orderId) {
        throw new Error('Failed to create order');
      }

      noteMetaOrder(orderResult.orderId);
      // Saved before the payment starts, so the delivery number is on the order when payment completes.
      await recordWhatsAppOptIn({
        orderId: orderResult.orderId,
        optIn: waNumber !== '',
        phone: waNumber,
        guestToken,
      });
      await recordWhatsAppMarketingOptIn({
        orderId: orderResult.orderId,
        optIn: marketingOptIn && waNumber !== '',
        phone: waNumber,
        guestToken,
      });

      // Prepare ticket lines for pawaPay
      const ticketLines = pricedSelections.map(selection => ({
        ticket_type_id: selection.ticket_type_id,
        quantity: selection.quantity,
        price_major: selection.price,
        currency: 'XOF'
      }));

      // Create pawaPay payment
      const idempotencyKey = `web-pawapay-${Date.now()}-${Math.random().toString(36).substring(7)}`;
      const pawapayResponse = await pawapayService.createPayment({
        idempotency_key: idempotencyKey,
        user_id: user?.id,
        // Phone-only guests have no inbox; EF still requires buyer_email or user_id.
        // Placeholder {digits}@temba.temp is not shown in UI. PawaPay v2 uses MSISDN only.
        buyer_email:
          user?.email ||
          resolveGuestEmail('', paymentDetails.phone) ||
          undefined,
        event_id: eventId,
        order_id: orderResult.orderId,
        event_date_id: eventDateId || null,
        ...(lineAllocations ? { line_allocations: lineAllocations } : {}),
        ticket_lines: ticketLines,
        amount_major: grandTotal,
        price_mode: 'effective',
        currency: 'XOF',
        method: 'mobile_money',
        phone: paymentDetails.phone,
        provider: paymentDetails.provider, // orange-money-bf, mtn-mobile-money, moov-money, etc.
        preAuthorisationCode: paymentDetails.preAuthorisationCode || undefined, // OTP for second attempt (if provided)
        return_url: `${window.location.origin}/payment/success?order=${orderResult.orderId}`,
        cancel_url: `${window.location.origin}/payment/cancelled?order=${orderResult.orderId}`,
        description: `Billets d'événement - ${eventId}`,
        ...(guestToken ? { guest_token: guestToken } : {}),
      });

      // ✅ BEST CASE: Payment URL redirect available (no OTP needed!)
      if (pawapayResponse.has_payment_redirect && pawapayResponse.payment_url) {
        console.log('🚀 Redirecting to pawaPay payment page (no OTP needed)');
        
        // Store payment details for saving after successful payment
        const shouldSave = useNewMethod && formData.saveMethod;
        const paymentDetailsForStorage = {
          method: 'mobile_money',
          saveMethod: shouldSave,
          provider: paymentDetails.provider,
          phone: paymentDetails.phone
        };

        localStorage.setItem('paymentDetails', JSON.stringify({
          orderId: orderResult.orderId,
          paymentToken: pawapayResponse.transaction_id || pawapayResponse.payment_token,
          paymentId: pawapayResponse.payment_id,
          eventId: eventId,
          provider: 'pawapay',
          isGuest: isGuestCheckout,
          guestToken,
          ...paymentDetailsForStorage
        }));

        // Use window.location.assign for smoother flow (same tab)
        window.location.assign(pawapayResponse.payment_url);
        return; // Exit - user will be redirected
      }

      // ⚠️ PRE_AUTH_REQUIRED: Show OTP field (fallback case)
      if (pawapayResponse.requires_pre_auth || pawapayResponse.error === 'PRE_AUTH_REQUIRED') {
        // The code is now asked before Payer, so this only happens for a saved Orange
        // number (no code field) or a stale form. Open the form with the code field.
        if (usingSavedMethod) {
          setUseNewMethod(true);
          setPaymentMethod('mobile_money');
          setFormData(prev => ({ ...prev, provider: 'orange', preAuthorisationCode: '' }));
        }
        const needCode = describeMobileMoneyError({ code: 'PRE_AUTH_REQUIRED' }, { amount: grandTotal, provider: 'orange' });
        setPayError(needCode);
        setOtpError(tx('Entrez le code à 6 chiffres reçu par SMS.'));
        trackCheckoutEvent('payment_failed', { provider: 'orange', error_code: 'PRE_AUTH_REQUIRED', error_kind: 'otp', stage: 'create_payment' });
        setIsProcessing(false);
        window.setTimeout(() => focusField('checkout-otp'), 100);
        return; // Wait for the buyer to enter the code and press Payer again
      }

      // ❌ ERROR: Payment creation failed
      if (!pawapayResponse.success) {
        throw new Error(pawapayResponse.error || pawapayResponse.error_message || 'Failed to create pawaPay payment');
      }

      // ✅ SUCCESS without redirect: Store and redirect to success page
      const shouldSave = useNewMethod && formData.saveMethod;
      const paymentDetailsForStorage = {
        method: 'mobile_money',
        saveMethod: shouldSave,
        provider: paymentDetails.provider,
        phone: paymentDetails.phone
      };

      localStorage.setItem('paymentDetails', JSON.stringify({
        orderId: orderResult.orderId,
        paymentToken: pawapayResponse.transaction_id || pawapayResponse.payment_token,
        paymentId: pawapayResponse.payment_id,
        eventId: eventId,
        provider: 'pawapay',
        isGuest: isGuestCheckout,
        guestToken,
        ...paymentDetailsForStorage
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
      return; // Exit after mobile money payment
    } catch (error: any) {
      console.error('Erreur de paiement:', error);
      if (isSessionExpiredError(error) || isAuthRecoveryError(error)) {
        toast(tx('Votre session a expiré. Achat possible sans compte.'));
        setIsProcessing(false);
        return;
      }
      if (paymentMethod === 'mobile_money') {
        // Keep everything the buyer typed: only the code is cleared when it was refused.
        const friendly = describeMobileMoneyError(
          { code: error?.code, message: error?.message },
          { amount: grandTotal, provider: formData.provider },
        );
        setPayError(friendly);
        trackCheckoutEvent('payment_failed', {
          provider: formData.provider,
          error_code: error?.code || 'UNKNOWN',
          error_kind: friendly.kind,
          stage: 'create_payment',
          amount: Math.round(grandTotal),
        });
        if (friendly.kind === 'otp') {
          setOtpError(tx('Entrez un nouveau code à 6 chiffres.'));
          setFormData(prev => ({ ...prev, preAuthorisationCode: '' }));
          window.setTimeout(() => focusField('checkout-otp'), 100);
        } else {
          window.setTimeout(() => document.querySelector('[data-testid="mm-pay-error"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
        }
      } else {
        trackCheckoutEvent('payment_failed', { method: 'card', error_code: error?.code || 'UNKNOWN', stage: 'create_payment' });
        toast.error(tx(error.message || '') || tx('Échec du traitement de la commande'));
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const ussdCode = orangeUssdCode(grandTotal);

  // ═══════════════════════════════════════════════════════
  // 🎫 FREE ORDER UI - Show simplified confirmation for free tickets
  // ═══════════════════════════════════════════════════════
  if (isFreeOrder) {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="bg-paper rounded-xl2 border border-line shadow-card p-5 md:p-6">
          {/* Free ticket header */}
          <div className="text-center mb-5">
            <div className="grid place-items-center w-14 h-14 rounded-full bg-green-50 mx-auto mb-3 ring-1 ring-green-200">
              <Gift className="h-7 w-7 text-green-600" />
            </div>
            <p className="eyebrow !mb-1">{tx("Prix bientôt disponible")}</p>
            <h2
              className="!text-[22px] !leading-[1.15] text-ink font-bold tracking-tight !mb-1.5"
              style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
            >
              {tx("Aucun paiement requis")}
            </h2>
            <p className="text-[13px] text-ink-mute">
              {tx("Réservez gratuitement vos billets en un clic.")}
            </p>
          </div>

          {/* Order summary */}
          <div className="bg-cream rounded-xl2 border border-line p-4 mb-4">
            <p className="eyebrow !mb-3 inline-flex items-center gap-1.5">
              <Ticket className="h-3.5 w-3.5 text-brand" />
              {tx("Récapitulatif")}
            </p>
            <div className="space-y-1.5">
              {pricedSelections.filter(s => s.quantity > 0).map((selection) => (
                <div key={selection.ticket_type_id} className="flex justify-between text-[13px]">
                  <span className="text-ink-mute tabular-nums">
                    {selection.quantity}{tx("× Billet")}
                  </span>
                  <span className="font-bold text-ink uppercase tracking-[0.04em] text-[12px]">
                    {tx("Prix bientôt disponible")}
                  </span>
                </div>
              ))}
            </div>
            <div className="border-t border-line mt-3 pt-2.5 flex justify-between items-baseline">
              <span className="text-[13px] font-bold text-ink">{tx("Total")}</span>
              <span
                className="text-[18px] font-bold text-green-600 tracking-tight"
                style={{ fontFamily: '"Plus Jakarta Sans", Inter, sans-serif' }}
              >
                {tx("Prix bientôt disponible")}
              </span>
            </div>
          </div>

          {/* Info message */}
          <div className="flex items-start gap-2.5 p-3 bg-brand-50 border border-brand/20 rounded-lg mb-4">
            <Check className="h-4 w-4 text-brand flex-shrink-0 mt-0.5" strokeWidth={3} />
            <p className="text-[12px] text-brand-800 leading-relaxed">
              <span className="font-bold">{tx("Confirmation par email.")}</span>{' '}
              {tx("Vous recevrez un email avec vos billets après la réservation.")}
            </p>
          </div>

          {/* Confirm button */}
          <button
            type="button"
            onClick={handleFreeReservation}
            disabled={isProcessing}
            className="w-full inline-flex items-center justify-center gap-2 h-12 px-4 bg-green-600 text-paper rounded-lg text-[14px] font-bold hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all active:scale-[0.985] shadow-card"
          >
            {isProcessing ? (
              <>
                <Loader className="h-5 w-5 animate-spin" />
                <span>{tx("Réservation en cours…")}</span>
              </>
            ) : (
              <>
                <Gift className="h-4 w-4" />
                <span>{tx("Confirmer la réservation")}</span>
              </>
            )}
          </button>
        </div>
      </div>
    );
  }

  // What is still missing before « Payer » can work (display only; validateForm stays the source of truth).
  const usingSavedMethod = Boolean(selectedSavedMethod && !useNewMethod);
  const missingForPay: string[] = [];
  if (paymentMethod === 'mobile_money' && !usingSavedMethod && !awaitingLogin) {
    const phoneReady = isBurkinaDialCode(phoneCountryCode)
      ? isBurkinaLocalNumber(formData.phone, phoneCountryCode)
      : isValidPhone(toInternationalPhone(formData.phone, phoneCountryCode));
    if (!phoneReady) missingForPay.push('votre numéro');
    if (formData.provider === 'orange' && otpValidationMessage(formData.preAuthorisationCode)) missingForPay.push('votre code à 6 chiffres');
  }
  const missingHint = missingForPay.length ? `Il manque ${missingForPay.join(' et ')}` : null;

  // ═══════════════════════════════════════════════════════
  // 💳 PAID ORDER UI - Normal payment flow
  // ═══════════════════════════════════════════════════════
  return (
    <div className="max-w-2xl mx-auto">
      <div className="bg-paper rounded-xl2 border border-line shadow-card p-4 md:p-6">

        <form
          onSubmit={(e) => {
            console.log('📋 [FORM] onSubmit handler called directly!', e.type);
            handleSubmit(e);
          }}
          className="space-y-5"
          noValidate
        >
          {isGuestCheckout && (
            <div className="flex items-center justify-between gap-3 text-[13px]">
              {identityMode === 'guest' ? (
                <>
                  <span className="text-ink-mute">{tx("Paiement sans compte")}</span>
                  <button
                    type="button"
                    onClick={() => setIdentityMode('account')}
                    className="py-1 font-bold text-brand hover:text-brand-700"
                  >
                    {tx("J’ai un compte")}
                  </button>
                </>
              ) : (
                <>
                  <span className="text-ink-mute">{tx("Connexion à votre compte")}</span>
                  <button
                    type="button"
                    onClick={() => setIdentityMode('guest')}
                    className="py-1 font-bold text-brand hover:text-brand-700"
                  >
                    {tx("Payer sans compte")}
                  </button>
                </>
              )}
            </div>
          )}
          {awaitingLogin && (
                <div className="space-y-3.5">
                  <p className="text-[13px] text-ink-mute leading-relaxed">
                    {tx("Connectez-vous ici. Le panier reste en place.")}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-cream rounded-xl border border-line">
                    <button
                      type="button"
                      onClick={() => { setLoginMethod('phone'); setLoginId(''); }}
                      className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-[12px] font-bold ${
                        loginMethod === 'phone' ? 'bg-paper text-brand shadow-card ring-1 ring-line' : 'text-ink-mute'
                      }`}
                    >
                      <Phone className="h-3.5 w-3.5" />
                      {tx("Téléphone")}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setLoginMethod('email'); setLoginId(''); }}
                      className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-[12px] font-bold ${
                        loginMethod === 'email' ? 'bg-paper text-brand shadow-card ring-1 ring-line' : 'text-ink-mute'
                      }`}
                    >
                      <Mail className="h-3.5 w-3.5" />
                      {tx("Email")}
                    </button>
                  </div>
                  {loginMethod === 'phone' ? (
                    <div className="flex">
                      <CountryCodeSelector value={loginCountryCode} onChange={setLoginCountryCode} />
                      <input
                        type="tel"
                        value={loginId}
                        onChange={(e) => setLoginId(e.target.value.replace(/[^\d\s]/g, ''))}
                        className="flex-1 h-11 px-3.5 border border-line border-l-0 rounded-r-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand tabular-nums"
                        placeholder="70 12 34 56"
                        autoComplete="tel"
                      />
                    </div>
                  ) : (
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-mute" />
                      <input
                        type="email"
                        value={loginId}
                        onChange={(e) => setLoginId(e.target.value)}
                        className="w-full h-11 pl-10 pr-3.5 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand"
                        placeholder={tx("vous@email.com")}
                        autoComplete="email"
                      />
                    </div>
                  )}
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-mute" />
                    <input
                      type={showLoginPassword ? 'text' : 'password'}
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="w-full h-11 pl-10 pr-11 border border-line rounded-lg bg-paper text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand"
                      placeholder={tx("Mot de passe")}
                      autoComplete="current-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPassword(v => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-mute hover:text-ink"
                      tabIndex={-1}
                    >
                      {showLoginPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleCheckoutLogin}
                    disabled={loginBusy}
                    className="w-full h-11 rounded-lg bg-brand text-paper text-[14px] font-bold disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {loginBusy ? <Loader className="w-4 h-4 animate-spin" /> : null}
                    {tx("Se connecter et payer")}
                  </button>
                  <p className="text-center text-[13px] text-ink-mute">
                    {tx("Pas encore de compte ?")}{' '}
                    <button
                      type="button"
                      onClick={() => onCreateAccount?.()}
                      className="font-bold text-brand hover:text-brand-700"
                    >
                      {tx("Créer un compte")}
                    </button>
                  </p>
                </div>
          )}

          {!awaitingLogin && (
          <>

          {/* Loading state */}
          {loadingSavedMethods && (
            <div className="flex items-center justify-center py-4">
              <Loader className="h-5 w-5 animate-spin text-brand" />
              <span className="ml-2 text-[13px] text-ink-mute">{tx("Chargement des méthodes sauvegardées…")}</span>
            </div>
          )}

          {/* Saved Payment Methods */}
          {!loadingSavedMethods && savedMethods.length > 0 && !useNewMethod && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="eyebrow !mb-0">{tx("Méthodes sauvegardées")}</p>
                <button
                  type="button"
                  onClick={() => setUseNewMethod(true)}
                  className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-brand hover:text-brand-700 transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tx("Nouvelle méthode")}
                </button>
              </div>

              <div className="space-y-2">
                {savedMethods
                  .sort((a, b) => {
                    if (a.method_type === 'mobile_money' && b.method_type !== 'mobile_money') return -1;
                    if (a.method_type !== 'mobile_money' && b.method_type === 'mobile_money') return 1;
                    if (a.is_default && !b.is_default) return -1;
                    if (!a.is_default && b.is_default) return 1;
                    return 0;
                  })
                  .map((method) => {
                    const selected = selectedSavedMethod === method.id;
                    return (
                      <div
                        key={method.id}
                        className={`flex items-center justify-between p-3.5 border rounded-xl cursor-pointer transition-all ${
                          selected
                            ? 'border-brand bg-brand-50 ring-2 ring-brand/15'
                            : 'border-line bg-paper hover:border-brand/40 hover:bg-cream'
                        }`}
                        onClick={() => {
                          setSelectedSavedMethod(method.id);
                          setPaymentMethod(method.method_type === 'mobile_money' ? 'mobile_money' : 'card');
                        }}
                      >
                        <div className="flex items-center gap-3">
                          <div className={`grid place-items-center w-10 h-10 rounded-lg ${selected ? 'bg-brand text-paper' : 'bg-cream text-ink'}`}>
                            {method.method_type === 'mobile_money' ? (
                              <Smartphone className="h-4.5 w-4.5" />
                            ) : (
                              <CreditCard className="h-4.5 w-4.5" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[13px] font-bold text-ink truncate">
                              {method.method_type === 'mobile_money'
                                ? method.provider
                                : (method.provider === 'Unknown' || method.provider === 'Carte' ? tx('Carte de Crédit') : method.provider)}
                            </p>
                            <p
                              className="text-[12px] text-ink-mute tabular-nums"
                              style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                            >
                              {formatAccountDisplay(method)}
                            </p>
                            {method.account_name && (
                              <p className="text-[11px] text-ink-mute/80">{method.account_name}</p>
                            )}
                            {method.is_default && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-[0.08em] bg-accent text-ink mt-1">
                                {tx("Défaut")}
                              </span>
                            )}
                          </div>
                        </div>
                        {selected && (
                          <div className="grid place-items-center w-7 h-7 rounded-full bg-brand text-paper flex-shrink-0">
                            <Check className="h-4 w-4" />
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* New Payment Method Form */}
          {(useNewMethod || savedMethods.length === 0) && !loadingSavedMethods && (
            <>
              {savedMethods.length > 0 && (
                <div className="flex items-center justify-between">
                  <p className="eyebrow !mb-0">{tx("Nouvelle méthode")}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setUseNewMethod(false);
                      setSelectedSavedMethod(savedMethods[0]?.id || null);
                    }}
                    className="text-[12px] font-medium text-ink-mute hover:text-ink transition-colors"
                  >
                    {tx("← Méthodes sauvegardées")}
                  </button>
                </div>
              )}

              {/* Unified Payment Method Selector — 3 tiles like the mobile app */}
              <p className="text-[13px] font-semibold text-ink">{tx("Payer avec")}</p>
              <div className={mobileMoneyAvailable ? 'grid grid-cols-3 gap-2 md:gap-3' : 'grid grid-cols-1 gap-2 md:gap-3'}>

                {/* Orange Money (XOF events only) */}
                {mobileMoneyAvailable && (
                <button
                  type="button"
                  onClick={() => { setPaymentMethod('mobile_money'); setOtpError(null); setPayError(null); setPhoneError(null); setFormData({ ...formData, provider: 'orange', preAuthorisationCode: '' }); trackCheckoutEvent('payment_method_selected', { event_id: eventId, method: 'mobile_money', provider: 'orange' }); }}
                  className={`relative flex flex-col items-center gap-1.5 md:gap-2 p-2 pt-3 pb-2 md:p-3 md:pt-4 md:pb-3 border-2 rounded-2xl transition-all ${
                    paymentMethod === 'mobile_money' && formData.provider === 'orange'
                      ? 'border-brand bg-brand/5'
                      : 'border-line bg-paper hover:border-brand/40'
                  }`}
                >
                  <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-sm bg-[#1a1a2e] flex-shrink-0">
                    <img src="/orange-money-seeklogo.png" alt={tx("Orange Money")} className="w-full h-full object-cover" />
                  </div>
                  <span className="text-[11px] font-bold leading-tight text-center text-ink">{tx("Orange Money")}</span>
                  <span className="hidden md:block text-[11px] text-ink-3">{tx("Code USSD")}</span>
                  {paymentMethod === 'mobile_money' && formData.provider === 'orange' && (
                    <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-brand text-white">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>
                )}

                {/* Moov Money (XOF events only) */}
                {mobileMoneyAvailable && (
                <button
                  type="button"
                  onClick={() => { setPaymentMethod('mobile_money'); setOtpError(null); setPayError(null); setPhoneError(null); setFormData({ ...formData, provider: 'moov', preAuthorisationCode: '' }); trackCheckoutEvent('payment_method_selected', { event_id: eventId, method: 'mobile_money', provider: 'moov' }); }}
                  className={`relative flex flex-col items-center gap-1.5 md:gap-2 p-2 pt-3 pb-2 md:p-3 md:pt-4 md:pb-3 border-2 rounded-2xl transition-all ${
                    paymentMethod === 'mobile_money' && formData.provider === 'moov'
                      ? 'border-brand bg-brand/5'
                      : 'border-line bg-paper hover:border-brand/40'
                  }`}
                >
                  <div className="w-14 h-14 rounded-2xl shadow-sm flex-shrink-0 relative overflow-hidden flex flex-col items-center justify-center pb-1" style={{ backgroundColor: '#1060B0' }}>
                    <img
                      src="/moov-money-transparent.png"
                      alt=""
                      className="w-10 object-contain flex-shrink-0"
                      style={{ height: '26px' }}
                    />
                    <div className="text-center leading-none mt-0.5">
                      <div className="text-white font-extrabold" style={{ fontSize: '9px' }}>{tx("Moov")}</div>
                      <div className="text-white/75 font-semibold" style={{ fontSize: '6px', letterSpacing: '0.5px' }}>{tx("Africa")}</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold leading-tight text-center text-ink">{tx("Moov Money")}</span>
                  <span className="hidden md:block text-[11px] text-ink-3">{tx("Sur le téléphone")}</span>
                  {paymentMethod === 'mobile_money' && formData.provider === 'moov' && (
                    <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-brand text-white">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>
                )}

                {/* Card */}
                <button
                  type="button"
                  onClick={() => { setPaymentMethod('card'); setOtpError(null); setPayError(null); setPhoneError(null); trackCheckoutEvent('payment_method_selected', { event_id: eventId, method: 'card' }); }}
                  className={`relative flex flex-col items-center gap-1.5 md:gap-2 p-2 pt-3 pb-2 md:p-3 md:pt-4 md:pb-3 border-2 rounded-2xl transition-all ${
                    paymentMethod === 'card'
                      ? 'border-brand bg-brand-50/60'
                      : 'border-line bg-paper hover:border-brand/40 hover:bg-cream'
                  }`}
                >
                  <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-sm bg-white border border-gray-100 flex flex-col items-center justify-center gap-1 p-2 flex-shrink-0">
                    <img src="/visa.svg" alt={tx("Visa")} className="w-full object-contain" style={{ height: '22px' }} />
                    <img src="/mastercard.svg" alt={tx("Mastercard")} className="object-contain" style={{ height: '22px', width: '40px' }} />
                  </div>
                  <span className="text-[11px] font-bold leading-tight text-center text-ink">{tx("Carte")}</span>
                  <span className="hidden md:block text-[11px] text-ink-3">{tx("Visa, Mastercard")}</span>
                  {paymentMethod === 'card' && (
                    <span className="absolute top-2 right-2 grid place-items-center w-5 h-5 rounded-full bg-brand text-white">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>

              </div>


              {/* Payment Details */}
              {paymentMethod === 'mobile_money' ? (
                <div className="space-y-4">
                  {isGuestCheckout && (
                    <div>
                      <label
                        htmlFor="guest-checkout-name"
                        className={`block text-[12px] font-semibold mb-1.5 ${nameError ? 'text-red-700' : 'text-ink'}`}
                      >
                        {tx("Nom complet")} <span className="font-medium text-ink-mute">{tx("(facultatif)")}</span>
                      </label>
                      <div className="relative">
                        <User className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${nameError ? 'text-red-500' : 'text-ink-mute'}`} />
                        <input
                          id="guest-checkout-name"
                          name="name"
                          ref={nameInputRef}
                          type="text"
                          value={formData.name}
                          onChange={(e) => {
                            setNameError(false);
                            setFormData({ ...formData, name: e.target.value });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              document.getElementById(paymentMethod === 'card' ? 'guest-checkout-email' : 'checkout-mm-phone')?.focus();
                            }
                          }}
                          className={`w-full h-11 pl-10 pr-3.5 rounded-lg bg-paper text-[16px] md:text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none transition-shadow ${
                            nameError
                              ? 'border-2 border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20'
                              : 'border border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                          }`}
                          placeholder={tx("Nom et prénom")}
                          autoComplete="name"
                          autoCapitalize="words"
                          enterKeyHint="next"
                          aria-invalid={nameError}
                          aria-describedby={nameError ? 'guest-checkout-name-error' : undefined}
                        />
                      </div>
                      {nameError && (
                        <p id="guest-checkout-name-error" role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">
                          {tx("Indiquez votre nom pour continuer.")}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Phone number */}
                  <div>
                    <label htmlFor="checkout-mm-phone" className="block text-[12px] font-semibold text-ink mb-1.5">
                      {tx("Numéro")} {formData.provider === 'moov' ? 'Moov Money' : 'Orange Money'}
                    </label>
                    <div className="flex">
                      <CountryCodeSelector value={phoneCountryCode} onChange={setPhoneCountryCode} />
                      <input
                        id="checkout-mm-phone"
                        name="mm-payment-phone"
                        type="tel"
                        value={formData.phone}
                        onChange={(e) => { setPhoneError(null); setFormData({ ...formData, phone: e.target.value.replace(/[^\d\s]/g, '') }); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            document.getElementById('checkout-pay')?.click();
                          }
                        }}
                        className={`flex-1 min-w-0 h-11 px-3.5 border border-l-0 rounded-r-lg bg-paper text-[16px] md:text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none transition-shadow tabular-nums ${
                          phoneError
                            ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20'
                            : 'border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                        }`}
                        placeholder="70 00 00 00"
                        inputMode="tel"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        enterKeyHint="go"
                        aria-invalid={Boolean(phoneError)}
                        aria-describedby={
                          phoneError
                            ? 'checkout-mm-phone-error'
                            : orangePrefixWarning(formData.phone, phoneCountryCode, formData.provider)
                              ? 'checkout-mm-phone-prefix-warning'
                              : undefined
                        }
                        style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                        required
                      />
                    </div>
                    {phoneError && (
                      <p id="checkout-mm-phone-error" role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{tx(phoneError)}</p>
                    )}
                    {!phoneError && orangePrefixWarning(formData.phone, phoneCountryCode, formData.provider) && (
                      <p id="checkout-mm-phone-prefix-warning" role="status" data-testid="orange-prefix-warning" className="mt-1.5 text-[12px] font-semibold text-amber-800">
                        {orangePrefixWarning(formData.phone, phoneCountryCode, formData.provider)}
                      </p>
                    )}
                    <p className="text-[11px] text-ink-mute/85 mt-1.5 leading-relaxed">
                      {isGuestCheckout
                        ? tx('Ce numéro paie et sert à retrouver vos billets.')
                        : tx('Burkina (+226) par défaut. Choisissez un autre pays si votre Orange ou Moov n’est pas burkinabè.')}
                    </p>
                    {showWhatsAppTicketNotice && (
                      <div className="mt-3">
                        <WhatsAppOptIn />
                      </div>
                    )}
                    {formData.provider !== 'orange' && (
                      <>
                        <details className="mt-2 md:hidden text-[13px] text-ink-2" data-testid="mm-howto-mobile">
                          <summary className="cursor-pointer font-semibold text-brand">{tx("Comment ça se passe ?")}</summary>
                          <div className="mt-2 rounded-xl border border-line bg-surf p-3 leading-relaxed">
                            <p>{tx("Gardez le téléphone près de vous et validez avec le code secret si Moov affiche une demande. Sinon, une page sécurisée s’ouvre.")}</p>
                          </div>
                        </details>
                        <div className="mt-3 hidden md:block rounded-xl border border-line bg-surf p-3 text-[13px] leading-relaxed text-ink-2">
                          <p className="font-semibold text-ink">{tx("Comment ça se passe")}</p>
                          <p className="mt-1">{tx("Gardez le téléphone près de vous et validez avec le code secret si Moov affiche une demande. Sinon, une page sécurisée s’ouvre.")}</p>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Orange Money: the 6-digit code is asked up front, before Payer */}
                  {formData.provider === 'orange' && (
                  <div id="pre-auth-field" data-testid="orange-otp-step" className="rounded-xl border border-brand/25 bg-brand-50 p-4">
                    <p className="text-[13px] font-bold text-ink">{tx("Pour payer avec Orange Money")}</p>
                    <ol className="mt-3 space-y-3 text-[13px] leading-snug text-ink-2">
                      <li className="flex gap-3">
                        <span className="mt-0.5 grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-brand text-[11px] font-bold text-white" aria-hidden>1</span>
                        <div className="min-w-0 flex-1">
                          <p>{tx("Sur votre téléphone Orange, composez :")}</p>
                          <div className="mt-1.5 flex items-stretch gap-1.5">
                            <code
                              data-testid="orange-ussd"
                              className="flex-1 rounded-lg border border-line bg-paper px-3 py-2 text-center text-[17px] font-bold tracking-[0.04em] text-ink"
                              style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                            >
                              {ussdCode}
                            </code>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(ussdCode);
                                  toast.success(tx('Code copié'));
                                } catch {
                                  /* clipboard unavailable: the code stays visible */
                                }
                              }}
                              className="grid w-11 place-items-center rounded-lg border border-line bg-paper text-ink hover:border-brand/40 hover:text-brand"
                              aria-label={tx("Copier le code à composer")}
                            >
                              <CopySimple size={18} />
                            </button>
                            <a
                              href={`tel:${encodeURIComponent(ussdCode)}`}
                              className="grid w-11 place-items-center rounded-lg border border-line bg-paper text-ink hover:border-brand/40 hover:text-brand"
                              aria-label={tx("Ouvrir le clavier du téléphone avec ce code")}
                            >
                              <PhoneCall size={18} />
                            </a>
                          </div>
                        </div>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-0.5 grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-brand text-[11px] font-bold text-white" aria-hidden>2</span>
                        <p>{tx("Validez avec votre code secret Orange Money. Vous recevez un")} <b className="text-ink">{tx("code à 6 chiffres")}</b> {tx("par SMS.")}</p>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-0.5 grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-brand text-[11px] font-bold text-white" aria-hidden>3</span>
                        <p>{tx("Saisissez ce code ci-dessous, puis appuyez sur Payer.")}</p>
                      </li>
                    </ol>
                    <p className="mt-2 text-[11px] leading-relaxed text-ink-mute">
                      {tx("Autre façon de faire : composez")} <span className="font-mono font-semibold">*144*4*6#</span>{tx(", puis entrez le montant et votre code secret.")}
                    </p>

                    <label htmlFor="checkout-otp" className="mt-4 block text-[12px] font-semibold text-ink">
                      {tx("Code à 6 chiffres reçu par SMS")}
                    </label>
                    <input
                      id="checkout-otp"
                      name="otp"
                      type="text"
                      value={formData.preAuthorisationCode}
                      onChange={(e) => {
                        const next = otpFromUserInput(e.target.value);
                        setOtpError(null);
                        setPayError(null);
                        setFormData({ ...formData, preAuthorisationCode: next });
                      }}
                      onPaste={(e) => {
                        const text = e.clipboardData?.getData('text') ?? '';
                        e.preventDefault();
                        setOtpError(null);
                        setPayError(null);
                        setFormData({ ...formData, preAuthorisationCode: extractOtp(text) });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          document.getElementById('checkout-pay')?.click();
                          return;
                        }
                        if (!e.ctrlKey && !e.metaKey && !e.altKey && !isOtpDigitKey(e.key)) {
                          e.preventDefault();
                        }
                      }}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="one-time-code"
                      enterKeyHint="go"
                      placeholder="000000"
                      aria-invalid={Boolean(otpError)}
                      aria-describedby={otpError ? 'checkout-otp-error' : 'checkout-otp-help'}
                      className={`mt-1.5 h-12 w-full rounded-lg bg-paper px-3.5 text-center text-[22px] font-bold tracking-[0.35em] text-ink placeholder:font-normal placeholder:tracking-[0.35em] placeholder:text-ink-mute/40 focus:outline-none transition-shadow tabular-nums ${
                        otpError
                          ? 'border-2 border-red-500 focus:ring-2 focus:ring-red-500/20'
                          : 'border border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                      }`}
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                    />
                    {otpError ? (
                      <p id="checkout-otp-error" role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{tx(otpError)}</p>
                    ) : (
                      <p id="checkout-otp-help" className="mt-1.5 text-[11px] text-ink-mute">
                        {tx("Générez le code juste avant de payer, avec le montant exact de la commande.")}
                      </p>
                    )}
                  </div>
                  )} {/* end Orange OTP step */}

                  {payError && (
                    <div
                      role="alert"
                      data-testid="mm-pay-error"
                      className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-[13px] leading-relaxed text-red-800"
                    >
                      <p className="flex items-start gap-2 font-semibold">
                        <WarningCircle size={18} weight="fill" className="mt-0.5 flex-shrink-0" />
                        <span>{payError.message}</span>
                      </p>
                      <a
                        href={SUPPORT_WHATSAPP}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-semibold text-red-800 underline"
                      >
                        <WhatsappLogo size={16} />
                        {tx("Besoin d’aide ? Écrivez-nous sur WhatsApp")}
                      </a>
                    </div>
                  )}

                  {isProcessing && (
                    <div role="status" data-testid="mm-processing" className="rounded-xl border border-line bg-surf p-3.5 text-[13px] leading-relaxed text-ink-2">
                      <p className="font-semibold text-ink">{tx("Paiement en cours, ne fermez pas cette page.")}</p>
                      <p className="mt-1">
                        {formData.provider === 'orange'
                          ? tx('Nous envoyons votre code à Orange Money. Cela peut prendre quelques secondes.')
                          : tx('Gardez votre téléphone près de vous : validez avec votre code secret si Moov affiche une demande.')}
                      </p>
                      <a
                        href={SUPPORT_WHATSAPP}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-semibold text-brand"
                      >
                        <WhatsappLogo size={16} />
                        {tx("Un souci ? WhatsApp Temba")}
                      </a>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {isGuestCheckout && (
                    <div>
                      <label
                        htmlFor="guest-checkout-name"
                        className={`block text-[12px] font-semibold mb-1.5 ${nameError ? 'text-red-700' : 'text-ink'}`}
                      >
                        {tx("Nom complet")} <span className="font-medium text-ink-mute">{tx("(facultatif)")}</span>
                      </label>
                      <div className="relative">
                        <User className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${nameError ? 'text-red-500' : 'text-ink-mute'}`} />
                        <input
                          id="guest-checkout-name"
                          name="name"
                          ref={nameInputRef}
                          type="text"
                          value={formData.name}
                          onChange={(e) => {
                            setNameError(false);
                            setFormData({ ...formData, name: e.target.value });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              document.getElementById(paymentMethod === 'card' ? 'guest-checkout-email' : 'checkout-mm-phone')?.focus();
                            }
                          }}
                          className={`w-full h-11 pl-10 pr-3.5 rounded-lg bg-paper text-[16px] md:text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none transition-shadow ${
                            nameError
                              ? 'border-2 border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20'
                              : 'border border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                          }`}
                          placeholder={tx("Nom et prénom")}
                          autoComplete="name"
                          autoCapitalize="words"
                          enterKeyHint="next"
                          aria-invalid={nameError}
                          aria-describedby={nameError ? 'guest-checkout-name-error' : undefined}
                        />
                      </div>
                      {nameError && (
                        <p id="guest-checkout-name-error" role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">
                          {tx("Indiquez votre nom pour continuer.")}
                        </p>
                      )}
                    </div>
                  )}
                  {isGuestCheckout && (
                    <>
                      <div>
                        <label htmlFor="guest-checkout-email" className="block text-[12px] font-semibold text-ink mb-1.5">
                          {tx("Adresse email")}
                        </label>
                        <div className="relative">
                          <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-mute" />
                          <input
                            id="guest-checkout-email"
                            name="email"
                            type="email"
                            value={formData.email}
                            onChange={(e) => { setEmailError(null); setFormData({ ...formData, email: e.target.value }); }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                document.getElementById('guest-checkout-phone')?.focus();
                              }
                            }}
                            className={`w-full h-11 pl-10 pr-3.5 rounded-lg bg-paper text-[16px] md:text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none transition-shadow ${
                              emailError
                                ? 'border-2 border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20'
                                : 'border border-line focus:border-brand focus:ring-2 focus:ring-brand/15'
                            }`}
                            placeholder={tx("vous@email.com")}
                            autoComplete="email"
                            inputMode="email"
                            autoCapitalize="none"
                            enterKeyHint="next"
                            aria-invalid={Boolean(emailError)}
                            required={!formData.phone.replace(/\s/g, '')}
                          />
                        </div>
                        {emailError && (
                          <p role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{tx(emailError)}</p>
                        )}
                      </div>
                      <div>
                        <label htmlFor="guest-checkout-phone" className="block text-[12px] font-semibold text-ink mb-1.5">
                          {tx("Téléphone")}
                          <span className="font-medium text-ink-mute"> {tx("· si pas d’e-mail")}</span>
                        </label>
                        <div className="flex">
                          <CountryCodeSelector value={phoneCountryCode} onChange={setPhoneCountryCode} />
                          <input
                            id="guest-checkout-phone"
                            name="tel"
                            type="tel"
                            value={formData.phone}
                            onChange={(e) => { setEmailError(null); setFormData({ ...formData, phone: e.target.value.replace(/[^\d\s]/g, '') }); }}
                            className="flex-1 min-w-0 h-11 px-3.5 border border-line border-l-0 rounded-r-lg bg-paper text-[16px] md:text-[14px] text-ink placeholder:text-ink-mute/60 focus:outline-none focus:border-brand tabular-nums"
                            placeholder="70 00 00 00"
                            inputMode="tel"
                            autoComplete="tel-national"
                            enterKeyHint="done"
                            required={!formData.email.trim()}
                          />
                        </div>
                        {phoneError && (
                          <p role="alert" className="mt-1.5 text-[12px] font-semibold text-red-600">{tx(phoneError)}</p>
                        )}
                      </div>
                      {showWhatsAppTicketNotice && (
                        <WhatsAppOptIn helper={tx("Un seul message avec le lien de vos billets, sur le téléphone ci-dessus. Pas de publicité.")} />
                      )}
                    </>
                  )}
                  {/* FX Quote Loading */}
                  {loadingFxQuote && (
                    <div className="flex items-center gap-2.5 p-3 bg-cream border border-line rounded-lg">
                      <Loader className="w-4 h-4 animate-spin text-brand flex-shrink-0" />
                      <span className="text-[13px] text-ink-mute">{tx("Récupération du taux de change…")}</span>
                    </div>
                  )}

                  {/* FX Quote Error (XOF only: other currencies are charged natively, no FX) */}
                  {usesXofFxQuote && !loadingFxQuote && !fxQuote && paymentMethod === 'card' && (
                    <div className="flex items-start gap-2.5 p-3 bg-red-50 border border-red-200 rounded-lg">
                      <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                      <span className="text-[13px] text-red-700 leading-relaxed">
                        {tx("Taux de change indisponible pour le moment.")}
                      </span>
                    </div>
                  )}

                  {/* Stripe Payment Form */}
                  {fxQuote && !loadingFxQuote && (
                    <StripeElementsProvider>
                      <StripePaymentForm
                        xofAmountMinor={usesXofFxQuote ? Math.round(grandTotal) : grandTotal}
                        eventId={eventId}
                        userId={user?.id}
                        guestEmail={isGuestCheckout ? formData.email.trim() : undefined}
                        guestPhone={isGuestCheckout && formData.phone ? toInternationalPhone(formData.phone, phoneCountryCode) : undefined}
                        tickets={tickets}
                        eventDateId={eventDateId}
                        lineAllocations={lineAllocations}
                        fxQuote={fxQuote}
                        subtotal={subtotal}
                        serviceFees={buyerFees}
                        currency={currency}
                        onOrderCreated={handleStripeOrderCreated}
                        onSuccess={handleStripePaymentSuccess}
                        onError={handleStripePaymentError}
                        isProcessing={isProcessing}
                        setIsProcessing={setIsProcessing}
                      />
                    </StripeElementsProvider>
                  )}

                  {/* Non-XOF (USD, ...): Stripe card form charged natively in the event currency */}
                  {isNativeCurrencyCheckout && paymentMethod === 'card' && grandTotal > 0 && (
                    <StripeElementsProvider>
                      <StripePaymentForm
                        xofAmountMinor={grandTotal}
                        eventId={eventId}
                        userId={user?.id}
                        guestEmail={isGuestCheckout ? formData.email.trim() : undefined}
                        guestPhone={isGuestCheckout && formData.phone ? toInternationalPhone(formData.phone, phoneCountryCode) : undefined}
                        tickets={tickets}
                        eventDateId={eventDateId}
                        lineAllocations={lineAllocations}
                        subtotal={subtotal}
                        serviceFees={buyerFees}
                        currency={chargeCurrency}
                        onOrderCreated={handleStripeOrderCreated}
                        onSuccess={handleStripePaymentSuccess}
                        onError={handleStripePaymentError}
                        isProcessing={isProcessing}
                        setIsProcessing={setIsProcessing}
                      />
                    </StripeElementsProvider>
                  )}

                  {/* Fallback to basic form if FX quote fails */}
                  {!isNativeCurrencyCheckout && !fxQuote && !loadingFxQuote && paymentMethod === 'card' && (
                    <div className="space-y-4">
                      <div className="flex items-start gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                        <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                        <span className="text-[13px] text-amber-800 leading-relaxed">
                          {tx("Formulaire carte basique activé. Le taux sera appliqué au moment du paiement.")}
                        </span>
                      </div>
                      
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
                          required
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
                            required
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
                            required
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
                          placeholder={tx("Nom complet tel qu'il apparaît sur la carte")}
                          required
                        />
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
              )}

              {/* Marketing opt-in at the bottom, below the payment instructions and the Orange OTP field. Checked by default. */}
              {(paymentMethod === 'mobile_money' || waNumber !== '') && (
                <WhatsAppMarketingOptIn checked={marketingOptIn} onChange={setMarketingOptIn} />
              )}

              {/* One-line reassurance */}
              <p className="flex items-center gap-1.5 text-[12px] text-ink-3">
                <LockSimple size={14} weight="bold" className="shrink-0 text-ink-3" aria-hidden />
                <span>{tx("Paiement sécurisé · aucun débit sans votre validation.")}</span>
              </p>

              {/* Save Payment Method Option - Only show for mobile money */}
              {user && paymentMethod === 'mobile_money' && (
                <label htmlFor="saveMethod" className="flex items-start gap-2.5 cursor-pointer group">
                  <input
                    type="checkbox"
                    id="saveMethod"
                    checked={formData.saveMethod}
                    onChange={(e) => setFormData({ ...formData, saveMethod: e.target.checked })}
                    className="mt-0.5 h-4 w-4 accent-brand cursor-pointer"
                  />
                  <span className="text-[13px] text-ink/85 leading-relaxed group-hover:text-ink transition-colors">
                    {tx("Sauvegarder cette méthode de paiement pour les prochains achats")}
                  </span>
                </label>
              )}
            </>
          )}

          {/* Total breakdown - only show for mobile money payments */}
          {paymentMethod === 'mobile_money' && (
            <div className={`border-t border-line pt-4 space-y-1.5 ${buyerFees > 0 || addonTotal > 0 ? '' : 'hidden md:block'}`}>
              <div className="flex justify-between text-[13px] text-ink-mute">
                <span>{tx("Sous-total")}</span>
                <span className="tabular-nums text-ink">{formatCheckoutPrice(subtotal, currency)}</span>
              </div>
              {buyerFees > 0 && (
              <div className="flex justify-between text-[13px] text-ink-mute">
                <span>{tx("Frais de service")}</span>
                <span className="tabular-nums text-ink">{formatCheckoutPrice(buyerFees, currency)}</span>
              </div>
              )}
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
                  {formatCheckoutPrice(grandTotal, currency)}
                </span>
              </div>
            </div>
          )}

          {/* Submit button only for mobile money payments */}
          {paymentMethod === 'mobile_money' && (
            <>
            {missingHint && (
              <p className="hidden text-center text-[12px] text-ink-3 md:block" data-testid="missing-hint-desktop">{tx(missingHint)}</p>
            )}
            <button
              type="button"
              id="checkout-pay"
              disabled={isProcessing}
              onClick={(e) => {
                console.log('🔴 [BUTTON] Clicked!', { 
                  isProcessing, 
                  paymentMethod, 
                  provider: formData.provider,
                  phone: formData.phone,
                  user: !!user
                });
                
                // Since form onSubmit isn't firing, call handleSubmit directly
                e.preventDefault();
                e.stopPropagation();
                
                // Get the form element to create a proper event
                const form = e.currentTarget.closest('form');
                if (form) {
                  console.log('📋 [BUTTON] Calling handleSubmit directly');
                  // Create a synthetic form event
                  const syntheticEvent = {
                    preventDefault: () => {},
                    stopPropagation: () => {},
                    currentTarget: form,
                    target: form
                  } as unknown as React.FormEvent<HTMLFormElement>;
                  
                  handleSubmit(syntheticEvent);
                } else {
                  console.error('❌ [BUTTON] Form not found!');
                }
              }}
              className="hidden h-14 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-bold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 md:inline-flex"
            >
              {isProcessing ? (
                <>
                  <Loader className="h-5 w-5 animate-spin" />
                  <span>{tx("Traitement en cours…")}</span>
                </>
              ) : (
                <>
                  <span>{tx("Payer")}</span>
                  <span className="tabular-nums">{formatCheckoutPrice(grandTotal, currency)}</span>
                  <span aria-hidden>→</span>
                </>
              )}
            </button>
            <div className="fixed inset-x-0 bottom-0 z-40 flex items-center gap-3 border-t border-line bg-white px-4 py-3 md:hidden">
              <div className="min-w-0 flex-1">
                {missingHint ? (
                  <p className="text-[12px] font-medium text-ink-3" data-testid="missing-hint">{tx(missingHint)}</p>
                ) : (
                  <p className="text-[12px] text-ink-3">{tx("Total")}</p>
                )}
                <p className="text-[16px] font-bold tabular-nums">{formatCheckoutPrice(grandTotal, currency)}</p>
              </div>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => document.getElementById('checkout-pay')?.click()}
                className="inline-flex h-12 items-center rounded-xl bg-brand px-4 text-[15px] font-semibold text-white disabled:opacity-50"
              >
                {isProcessing ? tx('Traitement…') : tx('Payer →')}
              </button>
            </div>
            </>
          )}
          </>
          )}
        </form>
      </div>
    </div>
  );
}