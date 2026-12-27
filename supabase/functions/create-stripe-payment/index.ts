// deno-lint-ignore-file no-explicit-any
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Stripe from "https://esm.sh/stripe@17.3.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import { metaAttribution } from "../_shared/metaCapi.ts";
import { checkLineAllocations, isUuid } from "../_shared/ticketLines.ts";
import { attachAttributionCode, buyerIdFromAuthHeader, candidateAttributionCode, parseAttributionCapturedAt, parseAttributionEventId, readGuestToken } from "../_shared/attribution.ts";
import { cancelRefusedOrder, holdOrderTickets, releaseOrderTickets } from "../_shared/ticketHolds.ts";
import { creditsFromPayload, releaseOrderCredits, reserveOrderCredits } from "../_shared/orderCredits.ts";
import {
  checkStripePaymentCurrency,
  computeOrderTicketTotal,
  normalizeCurrency,
  toMajorUnits,
  type TicketPricing,
} from "./currencyGuard.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-application-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const PLACEHOLDER_GUEST_EMAIL_DOMAIN = "@temba.temp";

function realGuestEmail(email?: string | null): string | undefined {
  const trimmed = (email || "").trim().toLowerCase();
  if (!trimmed || trimmed.endsWith(PLACEHOLDER_GUEST_EMAIL_DOMAIN)) return undefined;
  return trimmed;
}

function resolveGuestEmail(email?: string | null, phone?: string | null): string {
  const real = realGuestEmail(email);
  if (real) return real;
  const phoneDigits = (phone || "").replace(/\D/g, "");
  if (phoneDigits.length >= 8) return `${phoneDigits}${PLACEHOLDER_GUEST_EMAIL_DOMAIN}`;
  return "";
}

type CreatePaymentBody = {
  // Simple mode (for testing) - will auto-convert XOF to USD
  amount?: number;
  currency?: string;
  amount_is_minor?: boolean;
  
  // Advanced mode (for production) - with pre-calculated FX
  display_amount_minor?: number;      // e.g., 5000 (XOF)
  display_currency?: string;          // 'XOF' (default)
  charge_amount_minor?: number;       // e.g., 303 (USD cents)
  charge_currency?: string;           // 'USD' (default)
  
  // FX details (from fx-quote)
  fx_num?: number;
  fx_den?: number;
  fx_locked_at?: string;
  fx_margin_bps?: number;
  
  // Order details
  user_id?: string | null;
  event_id: string;
  order_id?: string | null;
  description?: string | null;
  idempotencyKey?: string | null;
  
  // Order creation data (new)
  create_order?: boolean;
  ticket_quantities?: { [key: string]: number };
  /** Single-date order: the chosen date (kept only if it belongs to event_id). */
  event_date_id?: string | null;
  /** Several dates: [{ticket_type_id, event_date_id, quantity}], per-type sums = ticket_quantities. */
  line_allocations?: Array<{ ticket_type_id: string; event_date_id: string; quantity: number }> | null;
  payment_method?: string;
  guest_email?: string | null;
  guest_phone?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  client_user_agent?: string | null;
  /** Candidate code from ?r= (legacy ?ref=). The database resolves it. */
  attribution_code?: string | null;
  /** Mobile sometimes sends the same ?r= code under this name only. */
  reseller_code?: string | null;
  attribution_event_id?: string | null;
  attribution_captured_at?: string | null;
  /** Wallet credits (F CFA) the signed-in buyer applies; held by the server, never debited by the app. */
  credits_major?: number;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  // Order whose tickets this request held (released again if the PaymentIntent cannot be created).
  let heldOrderId: string | null = null;
  // deno-lint-ignore no-explicit-any
  let heldDb: any = null;
  // Order whose wallet credits this request held (given back if we fail before the card form opens).
  let creditsOrderId: string | null = null;
  let creditsDb: any = null;

  try {
    const body: CreatePaymentBody = await req.json();
    const candidateCode = candidateAttributionCode(body.attribution_code, body.reseller_code);
    
    const {
      // Simple mode
      amount,
      currency = 'XOF',
      amount_is_minor = false,
      
      // Advanced mode
      display_amount_minor,
      display_currency = 'XOF',
      charge_amount_minor,
      charge_currency = 'USD',
      fx_num,
      fx_den,
      fx_locked_at,
      fx_margin_bps = 150,
      
      user_id,
      event_id,
      order_id,
      description,
      idempotencyKey,
      
      // Order creation data
      create_order = false,
      ticket_quantities,
      event_date_id,
      line_allocations,
      payment_method,
      guest_email,
      guest_phone,
    } = body;

    // Determine mode and validate
    const isSimpleMode = amount !== undefined && currency;
    const isAdvancedMode = display_amount_minor && charge_amount_minor && fx_num && fx_den && fx_locked_at;
    
    if (!event_id) {
      return new Response(
        JSON.stringify({ error: "Missing required field: event_id" }), 
        { status: 400, headers: cors }
      );
    }
    
    if (!isSimpleMode && !isAdvancedMode) {
      return new Response(
        JSON.stringify({ 
          error: "Either provide (amount, currency) for simple mode, or (display_amount_minor, charge_amount_minor, fx_num, fx_den, fx_locked_at) for advanced mode" 
        }), 
        { status: 400, headers: cors }
      );
    }

    // Handle simple mode with auto-conversion
    let finalDisplayAmount: number;
    let finalDisplayCurrency: string;
    let finalChargeAmount: number;
    let finalChargeCurrency: string;
    let finalFxNum: number;
    let finalFxDen: number;
    let finalFxLockedAt: string;
    
    if (isSimpleMode) {
      console.log("🔵 Simple mode: auto-converting", currency, "to USD");
      
      const normalizedCurrency = currency.toUpperCase();
      const rawAmount = amount_is_minor ? amount : Math.round(amount * 100);
      
      // Simple XOF to USD conversion (1 USD = 566 XOF + 1.5% margin)
      if (normalizedCurrency === 'XOF') {
        const baseXofPerUsd = 566; // Current market rate as of 2024
        const marginMultiplier = 1.015; // 1.5% margin
        const effectiveXofPerUsd = Math.round(baseXofPerUsd * marginMultiplier);
        
        // Sanity guard: expected band for XOF/USD
        if (baseXofPerUsd < 300 || baseXofPerUsd > 1000) {
          throw new Error(`FX source out of bounds: ${baseXofPerUsd} XOF/USD`);
        }
        
        const usdCents = Math.max(1, Math.round((rawAmount * 100) / effectiveXofPerUsd));
        
        // Safety rail: verify the implied rate is reasonable
        const implied = (rawAmount * 100) / usdCents;
        if (implied < 300 || implied > 1000) {
          throw new Error(`Implied FX out of bounds: ${implied.toFixed(2)} XOF/USD`);
        }
        
        finalDisplayAmount = rawAmount;
        finalDisplayCurrency = 'XOF';
        finalChargeAmount = usdCents;
        finalChargeCurrency = 'USD';
        finalFxNum = 100;
        finalFxDen = effectiveXofPerUsd;
        finalFxLockedAt = new Date().toISOString();
      } else {
        // For other currencies, use as-is
        finalDisplayAmount = rawAmount;
        finalDisplayCurrency = normalizedCurrency;
        finalChargeAmount = rawAmount;
        finalChargeCurrency = normalizedCurrency;
        finalFxNum = 1;
        finalFxDen = 1;
        finalFxLockedAt = new Date().toISOString();
      }
    } else {
      // Advanced mode - use provided values
      finalDisplayAmount = display_amount_minor!;
      finalDisplayCurrency = display_currency!;
      finalChargeAmount = charge_amount_minor!;
      finalChargeCurrency = charge_currency!;
      finalFxNum = fx_num!;
      finalFxDen = fx_den!;
      finalFxLockedAt = fx_locked_at!;
    }

    console.log("🔵 Creating Stripe payment with FX:", {
      display: `${finalDisplayAmount} ${finalDisplayCurrency}`,
      charge: `${finalChargeAmount} cents ${finalChargeCurrency}`,
      fx_rate: `1 ${finalChargeCurrency} = ${finalFxDen / finalFxNum} ${finalDisplayCurrency}`,
      event_id,
      order_id,
    });

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Create order if requested (to bypass RLS in production)
    let finalOrderId = order_id;
    let createdGuestToken: string | null = null;
    if (create_order && !order_id && ticket_quantities && payment_method) {
      console.log("🔵 Creating order via Edge Function (bypassing RLS)");
      
      // Calculate total amount from ticket quantities
      const { data: ticketTypes } = await supabase
        .from('ticket_types')
        .select('id, price')
        .in('id', Object.keys(ticket_quantities));

      if (!ticketTypes || ticketTypes.length === 0) {
        throw new Error('Ticket types not found');
      }

      const totalAmount = ticketTypes.reduce((sum, ticket) => {
        const quantity = ticket_quantities[ticket.id] || 0;
        return sum + (ticket.price * quantity);
      }, 0);

      console.log("🔵 Order total calculated:", totalAmount);

      // Dates: several dates -> line_allocations (refused if they don't add up),
      // one date -> orders.event_date_id. Nothing sent -> no date, as before.
      let orderEventDateId: string | null = null;
      let orderLines: Array<{ ticket_type_id: string; event_date_id: string | null; quantity: number }> | null = null;
      if (Array.isArray(line_allocations) && line_allocations.length > 0) {
        const checked = await checkLineAllocations(supabase, event_id, ticket_quantities, line_allocations);
        if (!checked.ok) {
          console.error("❌ Invalid line_allocations:", checked.reason);
          return new Response(
            JSON.stringify({ error: "Les billets par date ne correspondent pas à la commande" }),
            { status: 400, headers: cors }
          );
        }
        if (checked.single) orderEventDateId = checked.single;
        else orderLines = checked.lines;
      } else if (isUuid(event_date_id)) {
        const { data: dateRow } = await supabase
          .from("event_dates")
          .select("id")
          .eq("id", event_date_id)
          .eq("event_id", event_id)
          .maybeSingle();
        orderEventDateId = dateRow?.id ?? null;
      }

      const resolvedGuestEmail = resolveGuestEmail(guest_email, guest_phone);
      const storedGuestPhone = guest_phone?.trim() || "";

      if (!user_id && !resolvedGuestEmail) {
        throw new Error("E-mail ou téléphone requis pour payer sans compte");
      }

      // Create order using service role (bypasses RLS)
      const { data: orderData, error: orderError } = await supabase
        .from('orders')
        .insert({
          user_id: user_id || null,
          event_id: event_id,
          total: totalAmount,
          status: 'AWAITING_PAYMENT',
          payment_method: payment_method,
          ticket_quantities: ticket_quantities,
          // Constraint order_user_or_guest_check requires guest_email when user_id is null.
          // Phone-only guests use a placeholder inbox; lookup ignores those for email search.
          guest_email: resolvedGuestEmail || null,
          visible_in_history: false,
          ...(orderEventDateId ? { event_date_id: orderEventDateId } : {}),
          ...(orderLines ? { line_allocations: orderLines } : {}),
          ...(candidateCode ? { attribution_code: candidateCode } : {}),
        })
        .select('id')
        .single();

      if (orderError) {
        console.error("❌ Failed to create order:", orderError);
        throw new Error(`Failed to create order: ${orderError.message}`);
      }

      finalOrderId = orderData.id;
      console.log("✅ Order created successfully:", finalOrderId);

      if (!user_id && resolvedGuestEmail && finalOrderId) {
        createdGuestToken = crypto.randomUUID();
        const guestRow: Record<string, string> = {
          order_id: finalOrderId,
          email: resolvedGuestEmail,
          token: createdGuestToken,
        };
        if (storedGuestPhone) guestRow.phone = storedGuestPhone;
        const { error: guestErr } = await supabase.from("guest_orders").insert(guestRow);
        if (guestErr) {
          console.error("⚠️ guest_orders insert failed:", guestErr.message);
          createdGuestToken = null;
        } else {
          console.log("✅ guest_orders token created", storedGuestPhone ? "(with phone)" : "(email only)");
        }
      }
    }

    // Candidate code only. A pre-existing order is updated only for its buyer.
    // A failure here does not change the amount or stop the payment.
    const createdHere = Boolean(create_order && !order_id && finalOrderId);
    await attachAttributionCode(supabase, finalOrderId, candidateCode, {
      createdInThisRequest: createdHere,
      jwtUserId: createdHere ? null : await buyerIdFromAuthHeader(supabase, req),
      guestToken: createdHere ? null : readGuestToken(req),
    }, {
      eventId: parseAttributionEventId(body.attribution_event_id),
      capturedAt: parseAttributionCapturedAt(body.attribution_captured_at),
    });

    // Check idempotency
    if (idempotencyKey) {
      const { data: existing } = await supabase
        .from("idempotency_keys")
        .select("key, payment_id")
        .eq("key", idempotencyKey)
        .maybeSingle();

      if (existing?.payment_id) {
        console.log("⚠️ Duplicate request detected:", idempotencyKey);
        
        const { data: existingPayment } = await supabase
          .from("payments")
          .select("id, stripe_payment_intent_id, token, order_id")
          .eq("id", existing.payment_id)
          .maybeSingle();

        if (existingPayment?.stripe_payment_intent_id) {
          const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { 
            apiVersion: "2024-06-20" 
          });
          const intent = await stripe.paymentIntents.retrieve(
            existingPayment.stripe_payment_intent_id
          );
          
          console.log("✅ Returning existing payment:", existingPayment.id);
          let guestToken = createdGuestToken;
          if (!guestToken && existingPayment.order_id) {
            const { data: guestOrder } = await supabase
              .from("guest_orders")
              .select("token")
              .eq("order_id", existingPayment.order_id)
              .maybeSingle();
            guestToken = guestOrder?.token ?? null;
          }
          return new Response(
            JSON.stringify({ 
              clientSecret: intent.client_secret, 
              paymentId: existingPayment.id,
              orderId: existingPayment.order_id,
              paymentToken: existingPayment.token,
              guestToken,
              duplicate: true 
            }), 
            { headers: cors }
          );
        }
      }
    }

    // Hold the tickets before the card form opens, so nobody pays for a seat that is
    // already gone. A retry of the same order keeps its hold.
    const hold = await holdOrderTickets(supabase, finalOrderId);
    if (!hold.ok) {
      if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
      return new Response(
        JSON.stringify({ error: hold.message, code: "SOLD_OUT", details: hold.detail, orderId: finalOrderId }),
        { status: 409, headers: cors }
      );
    }
    if (hold.heldHere) {
      heldOrderId = finalOrderId ?? null;
      heldDb = supabase;
    }

    // Wallet credits: held on the server for this order before the card form opens.
    // XOF has no minor unit, so the display amount is the F CFA the buyer pays by card.
    const creditsMajor = creditsFromPayload(body.credits_major);
    if (creditsMajor > 0) {
      const credit = await reserveOrderCredits(supabase, req, {
        orderId: finalOrderId,
        userId: user_id ?? null,
        credits: creditsMajor,
        paymentAmountMajor: finalDisplayCurrency === "XOF" ? finalDisplayAmount : 0,
      });
      if (!credit.ok) {
        if (heldOrderId && heldDb) await releaseOrderTickets(heldDb, heldOrderId);
        heldOrderId = null;
        if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
        return new Response(
          JSON.stringify({ error: credit.message, code: credit.code, orderId: finalOrderId }),
          { status: credit.status, headers: cors }
        );
      }
      creditsOrderId = finalOrderId ?? null;
      creditsDb = supabase;
    }

    // Server-side currency + amount guard.
    // The event currency (events.currency) is authoritative. Non-XOF events (USD, ...) must be
    // paid in that currency for the real order total; XOF keeps the live flow and only refuses
    // spoofed currencies or amounts clearly below the order.
    let guardedEventCurrency = "XOF";
    {
      const refuse = async (status: number, code: string, error: string) => {
        if (creditsOrderId && creditsDb) await releaseOrderCredits(creditsDb, creditsOrderId);
        creditsOrderId = null;
        if (heldOrderId && heldDb) await releaseOrderTickets(heldDb, heldOrderId);
        heldOrderId = null;
        if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
        console.warn("create-stripe-payment refused:", code, { event_id, order_id: finalOrderId });
        return new Response(
          JSON.stringify({ error, code, orderId: finalOrderId ?? null }),
          { status, headers: cors },
        );
      };

      const { data: guardEvent, error: guardEventErr } = await supabase
        .from("events")
        .select("id, currency")
        .eq("id", event_id)
        .maybeSingle();
      if (guardEventErr || !guardEvent) {
        return await refuse(400, "EVENT_NOT_FOUND", "Événement introuvable.");
      }
      guardedEventCurrency = normalizeCurrency(guardEvent.currency);

      let guardOrder: any = null;
      if (finalOrderId) {
        const { data } = await supabase
          .from("orders")
          .select("id, event_id, total, status, ticket_quantities, event_date_id, line_allocations, addons_total")
          .eq("id", finalOrderId)
          .maybeSingle();
        guardOrder = data ?? null;
      }
      const orderFound = Boolean(guardOrder && String(guardOrder.event_id) === String(event_id));

      let expectedMajor: number | null = null;
      const alternateExpectedMajor: number[] = [];
      if (orderFound) {
        const quantities = (guardOrder.ticket_quantities ?? {}) as Record<string, unknown>;
        const ids = Object.keys(quantities).filter((id) =>
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
        );
        const pricing = new Map<string, TicketPricing>();
        if (ids.length > 0) {
          const [{ data: types }, { data: overrides }, { data: tiers }] = await Promise.all([
            supabase.from("ticket_types").select("id, price").in("id", ids),
            supabase.from("event_date_ticket_prices").select("ticket_type_id, event_date_id, price").in("ticket_type_id", ids),
            supabase.from("ticket_price_tiers").select("id, ticket_type_id, price, starts_at, ends_at, status, created_at").in("ticket_type_id", ids),
          ]);
          for (const t of types ?? []) {
            pricing.set(String(t.id).toLowerCase(), { basePrice: Number(t.price) || 0, dateOverrides: new Map(), tiers: [] });
          }
          for (const o of overrides ?? []) {
            pricing.get(String(o.ticket_type_id).toLowerCase())?.dateOverrides.set(String(o.event_date_id).toLowerCase(), Number(o.price) || 0);
          }
          for (const t of tiers ?? []) {
            pricing.get(String(t.ticket_type_id).toLowerCase())?.tiers.push(t);
          }
        }
        const ticketsMajor = ids.length > 0 && pricing.size > 0
          ? computeOrderTicketTotal(guardOrder, pricing, new Date(), guardedEventCurrency !== "XOF")
          : Number(guardOrder.total) || 0;

        // Buyer service fees, same rules as the apps (0 today: buyer fees are off).
        let buyerFee = 0;
        if (ids.length > 0) {
          const selections = ids.map((id) => ({
            ticket_type_id: id,
            quantity: Number(quantities[id]) || 0,
            price: pricing.get(id.toLowerCase())?.basePrice ?? 0,
          }));
          const { data: fee, error: feeErr } = await supabase.rpc("_buyer_service_fee", {
            p_event_id: event_id,
            p_selections: selections,
          });
          if (!feeErr && Number.isFinite(Number(fee))) buyerFee = Number(fee);
        }
        const addons = Number(guardOrder.addons_total) || 0;

        // Wallet credits actually held by the server for this order.
        let heldCredits = 0;
        if (creditsMajor > 0) {
          const { data: reserved } = await supabase
            .from("credit_transactions")
            .select("amount")
            .eq("reference_id", finalOrderId)
            .eq("type", "reserved")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          heldCredits = reserved ? Math.abs(Number(reserved.amount) || 0) : 0;
        }

        expectedMajor = Math.max(0, ticketsMajor + buyerFee + addons - heldCredits);
        const orderTotal = Number(guardOrder.total);
        if (Number.isFinite(orderTotal)) {
          alternateExpectedMajor.push(Math.max(0, orderTotal + buyerFee + addons - heldCredits));
        }
      }

      const verdict = checkStripePaymentCurrency({
        eventCurrency: guardedEventCurrency,
        mode: isSimpleMode ? "simple" : "advanced",
        requestedCurrency: currency,
        displayCurrency: finalDisplayCurrency,
        chargeCurrency: finalChargeCurrency,
        displayAmountMinor: finalDisplayAmount,
        chargeAmountMinor: finalChargeAmount,
        expectedMajor,
        alternateExpectedMajor,
        orderFound,
      });
      if (!verdict.ok) {
        return await refuse(verdict.status, verdict.code, verdict.error);
      }
    }

    // Initialize Stripe
    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { 
      apiVersion: "2024-06-20" 
    });

    // Create Stripe PaymentIntent with final currency
    console.log("🔷 Creating Stripe PaymentIntent...");
    const intent = await stripe.paymentIntents.create(
      {
        amount: finalChargeAmount,
        currency: finalChargeCurrency.toLowerCase(),
        description: description ?? `Event ticket purchase - ${event_id}`,
        metadata: {
          user_id: user_id ?? "guest",
          event_id,
          order_id: finalOrderId ?? order_id ?? "",
          provider: "stripe",
          platform: "temba",
          display_amount: String(finalDisplayAmount),
          display_currency: finalDisplayCurrency,
          charge_amount: String(finalChargeAmount),
          charge_currency: finalChargeCurrency,
          fx_rate: `${finalFxNum}/${finalFxDen}`,
          fx_locked_at: finalFxLockedAt,
          fx_margin_bps: String(fx_margin_bps),
        },
        automatic_payment_methods: { enabled: true },
      },
      idempotencyKey ? { idempotencyKey } : undefined
    );

    console.log("✅ PaymentIntent created:", intent.id);

    // Create payment record with both amounts AND order_id
    const paymentToken = `stripe-token-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    const { data: paymentRow, error: insertErr } = await supabase
      .from("payments")
      .insert({
        user_id: user_id ?? null,
        event_id,
        order_id: finalOrderId ?? null, // ✅ FIXED: Use finalOrderId (created or provided)
        token: paymentToken,
        
        // Legacy fields (for backward compatibility). payments.amount is in major units
        // (XOF: whole F CFA, unchanged; USD: dollars, while display_amount_minor keeps the cents).
        amount: guardedEventCurrency === "XOF" ? finalDisplayAmount : toMajorUnits(finalDisplayAmount, finalDisplayCurrency),
        currency: finalDisplayCurrency,
        
        // New FX tracking fields
        display_currency: finalDisplayCurrency,
        display_amount_minor: finalDisplayAmount,
        charge_currency: finalChargeCurrency,
        charge_amount_minor: finalChargeAmount,
        fx_rate_numerator: finalFxNum,
        fx_rate_denominator: finalFxDen,
        fx_locked_at: finalFxLockedAt,
        fx_margin_bps,
        
        // Stripe fields
        status: "pending",
        provider: "stripe",
        payment_method: "credit_card",
        stripe_payment_intent_id: intent.id,
        
        // Metadata (for additional info)
        metadata: { 
          description, 
          intent_status: intent.status,
          fx_rate_display: `1 ${finalChargeCurrency} = ${(finalFxDen / finalFxNum).toFixed(2)} ${finalDisplayCurrency}`,
          ...metaAttribution(req, {
            fbp: body.fbp,
            fbc: body.fbc,
            client_user_agent: body.client_user_agent,
            phone: guest_phone,
            email: guest_email,
          }),
        },
      })
      .select("id, token, order_id")
      .single();

    if (insertErr || !paymentRow) {
      console.error("❌ Failed to create payment record:", insertErr);
      console.error("❌ Insert error details:", JSON.stringify(insertErr, null, 2));
      throw new Error(`Failed to create payment record in database: ${JSON.stringify(insertErr)}`);
    }

    console.log("✅ Payment record created:", paymentRow.id);

    // Store idempotency key
    if (idempotencyKey) {
      await supabase
        .from("idempotency_keys")
        .upsert(
          { key: idempotencyKey, payment_id: paymentRow.id }, 
          { onConflict: "key" }
        );
      console.log("✅ Idempotency key stored");
    }

    console.log("🎉 Payment creation successful");
    return new Response(
      JSON.stringify({ 
        clientSecret: intent.client_secret, 
        paymentId: paymentRow.id,
        paymentToken: paymentRow.token, // ✅ FIXED: Return token for redirect
        orderId: finalOrderId, // ✅ FIXED: Return finalOrderId (created or provided)
        guestToken: createdGuestToken,
        status: intent.status,
        display_amount: `${finalDisplayAmount.toLocaleString('fr-FR')} ${finalDisplayCurrency}`,
        charge_amount: `${finalChargeCurrency === 'USD' ? '$' : ''}${(finalChargeAmount / 100).toFixed(2)} ${finalChargeCurrency}`,
        fx_rate: `${finalFxDen / finalFxNum}`,
        order_created: create_order && !order_id, // Indicate if order was created
      }), 
      { headers: cors }
    );

  } catch (e: any) {
    console.error("❌ create-stripe-payment error:", e.message);
    if (heldOrderId && heldDb) await releaseOrderTickets(heldDb, heldOrderId);
    if (creditsOrderId && creditsDb) await releaseOrderCredits(creditsDb, creditsOrderId);
    console.error("Stack:", e.stack);
    
    return new Response(
      JSON.stringify({ 
        error: e?.message ?? "Internal server error",
        type: e?.type ?? "unknown_error"
      }), 
      { status: 500, headers: cors }
    );
  }
});
