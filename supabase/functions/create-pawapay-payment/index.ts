import { parseQuote, reconcileCharge } from "../_shared/priceReconcile.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { qstashPublish } from "../_shared/upstash.ts";
import { metaAttribution } from "../_shared/metaCapi.ts";
import { checkLineAllocations } from "../_shared/ticketLines.ts";
import { attachAttributionCode, buyerIdFromAuthHeader, candidateAttributionCode, parseAttributionCapturedAt, parseAttributionEventId, readGuestToken } from "../_shared/attribution.ts";
import { cancelRefusedOrder, holdOrderTickets, releaseOrderTickets } from "../_shared/ticketHolds.ts";
import { creditsFromPayload, releaseOrderCredits, reserveOrderCredits } from "../_shared/orderCredits.ts";
import { classifyInitiation, frenchFailureMessage, providerMismatchMessage, toBfMsisdn } from "../_shared/pawapayDeposit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-application-name, x-guest-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface CreatePawaPayPaymentRequest {
  idempotency_key: string;
  user_id?: string;  // optional for guest checkout
  buyer_email?: string;  // for guest checkout
  event_id: string;
  order_id?: string;  // order ID if already created
  event_date_id?: string | null;  // NEW: For multi-date events
  /** Several dates: [{ticket_type_id, event_date_id, quantity}], per-type sums = ticket_quantities. */
  line_allocations?: Array<{ ticket_type_id: string; event_date_id: string; quantity: number }> | null;
  ticket_lines?: Array<{
    ticket_type_id: string;
    quantity: number;
    price_major: number;  // major units (e.g., 5000 XOF)
    currency: string;
  }>;
  ticket_quantities?: Record<string, number>;  // NEW: For order creation (e.g., { "ticket-type-id": 2 })
  amount_major: number;  // major units for UI
  price_mode?: 'effective';  // new clients: amount already includes the server price
  /** Wallet credits (F CFA) the signed-in buyer applies; held by the server, never debited by the app. */
  credits_major?: number;
  currency: string;
  method: 'mobile_money';
  phone: string;  // required for mobile money
  provider: string;  // orange_money, mtn_mobile_money, moov_money, etc.
  payment_method?: string;  // NEW: Required if create_order is true (e.g., 'MOBILE_MONEY')
  create_order?: boolean;  // NEW: Create order if it doesn't exist (similar to Stripe)
  preAuthorisationCode?: string;  // OTP code for second attempt (optional)
  pre_authorisation_code?: string;  // Alternative field name
  otpCode?: string;  // Alternative field name
  return_url?: string;
  cancel_url?: string;
  description: string;
  fbp?: string;
  fbc?: string;
  client_user_agent?: string;
  /** Candidate code from ?r= (legacy ?ref=). The database resolves it. */
  attribution_code?: string | null;
  /** Mobile sometimes sends the same ?r= code under this name only. */
  reseller_code?: string | null;
  attribution_event_id?: string | null;
  attribution_captured_at?: string | null;
}

// Helper to extract payment URL from pawaPay response (normalize all possible field names)
function extractPaymentUrl(responseData: any): string | undefined {
  return (
    responseData.paymentUrl ??
    responseData.payment_url ??
    responseData.redirectUrl ??
    responseData.redirect_url ??
    undefined
  ) ?? undefined;
}

// Helper to detect if pawaPay response indicates pre-authorization is required
function isPreAuthRequired(responseData: any): boolean {
  const msg = (
    responseData.failureReason?.failureMessage?.toLowerCase() ??
    responseData.failureReason?.failureCode?.toLowerCase() ??
    ""
  );
  // Broad but safe checks for pre-auth requirement
  return (
    msg.includes("pre-authorisation") ||
    msg.includes("pre authorisation") ||
    msg.includes("pre-authorization") ||
    msg.includes("pre authorization") ||
    msg.includes("otp") ||
    (responseData.failureReason?.failureCode === "INVALID_PARAMETER" && 
     msg.includes("orange_bfa"))
  );
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { 
      headers: corsHeaders,
      status: 204 
    });
  }

  // Order whose tickets this request held (released again if we fail before the operator has it).
  let heldOrderId: string | null = null;
  // Order whose wallet credits this request held (given back if we stop before the operator has it).
  let creditsOrderId: string | null = null;

  try {
    console.log("🚀 pawaPay Payment Function Started");

    // Get environment variables
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const pawapayApiKey = Deno.env.get("PAWAPAY_API_KEY");
    const pawapayApiSecret = Deno.env.get("PAWAPAY_API_SECRET");
    const pawapayMode = Deno.env.get("PAWAPAY_MODE") || "production";

    console.log("Environment check:", {
      supabaseUrl: !!supabaseUrl,
      supabaseServiceKey: !!supabaseServiceKey,
      pawapayApiKey: !!pawapayApiKey,
      pawapayApiSecret: !!pawapayApiSecret,
      pawapayMode: pawapayMode
    });

    if (!supabaseUrl || !supabaseServiceKey) {
      throw new Error("Supabase configuration missing. Please configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    }

    if (!pawapayApiKey) {
      throw new Error("pawaPay configuration missing. Please configure PAWAPAY_API_KEY in Supabase secrets.");
    }
    
    // PAWAPAY_API_SECRET is optional - some pawaPay accounts may not require it
    // If not provided, we'll only use the API key in Authorization header

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Parse request body
    let payload: CreatePawaPayPaymentRequest;
    try {
      const requestBody = await req.text();
      console.log("Raw request body:", requestBody);
      
      payload = JSON.parse(requestBody);
      console.log("pawaPay payment request payload:", {
        idempotency_key: payload.idempotency_key,
        event_id: payload.event_id,
        amount_major: payload.amount_major,
        currency: payload.currency,
        method: payload.method,
        provider: payload.provider,
        phone: payload.phone,
        buyer_email: payload.buyer_email,
        user_id: payload.user_id
      });
    } catch (parseError) {
      console.error("Failed to parse request body:", parseError);
      throw new Error(`Invalid request body format: ${parseError.message}`);
    }

    const candidateCode = candidateAttributionCode(payload.attribution_code, payload.reseller_code);

    // Validate required fields
    if (!payload.event_id) {
      throw new Error("Missing required field: event_id");
    }
    if (!payload.amount_major) {
      throw new Error("Missing required field: amount_major");
    }
    if (!payload.currency) {
      throw new Error("Missing required field: currency");
    }
    if (!payload.phone) {
      throw new Error("Missing required field: phone (required for mobile money)");
    }
    if (!payload.provider) {
      throw new Error("Missing required field: provider");
    }
    if (!payload.description) {
      throw new Error("Missing required field: description");
    }

    // Validate currency - pawaPay only handles XOF for mobile money
    if (payload.currency !== 'XOF') {
      throw new Error("pawaPay mobile money payments must be in XOF currency");
    }

    // Phone + operator checks run before any order/payment row is written, so a
    // bad number no longer leaves a pending payment behind.
    const earlyProvider = ['moov', 'moov-money', 'moov_money'].includes(String(payload.provider).toLowerCase()) ? 'MOOV_BFA' : null;
    const earlyMsisdn = toBfMsisdn(payload.phone);
    if (earlyProvider === 'MOOV_BFA') {
      if (!earlyMsisdn) {
        return new Response(JSON.stringify({ status: "ERROR", error_code: "INVALID_PHONE_NUMBER", message: "Numéro Moov invalide. Saisissez les 8 chiffres de votre numéro Moov (ex. 70 12 34 56)." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const mismatch = providerMismatchMessage(earlyProvider, earlyMsisdn);
      if (mismatch) {
        return new Response(JSON.stringify({ status: "ERROR", error_code: "PROVIDER_MISMATCH", message: mismatch }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    // Orange BF needs the OTP before anything is sent. Answer PRE_AUTH_REQUIRED here,
    // before the order/payment rows are written: the old order left one "pending"
    // payment per OTP prompt (most of the 800+ pending pawaPay rows were never sent).
    const earlyOtp = payload.preAuthorisationCode || payload.pre_authorisation_code || payload.otpCode;
    if (['orange', 'orange-money-bf', 'orange-money'].includes(String(payload.provider).toLowerCase()) && !earlyOtp) {
      return new Response(
        JSON.stringify({
          status: "PRE_AUTH_REQUIRED",
          requires_otp: true,
          message: "Orange Money (BF) requiert un code OTP.",
          provider: "ORANGE_BFA",
          instructions: {
            ussd_code_template: "*144*4*6*{amount}#",
            amount: Math.round(Number(payload.amount_major)).toString(),
            currency: payload.currency
          }
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Internal record only — pawaPay v2 deposits use MSISDN, not this email.
    let customerEmail = (payload.buyer_email || "").trim();
    if (!customerEmail && payload.user_id) {
      const { data: userProfile, error: userError } = await supabase
        .from("profiles")
        .select("email")
        .eq("user_id", payload.user_id)
        .maybeSingle();
      if (userError) {
        console.error("Failed to get user email:", userError);
      }
      customerEmail = (userProfile?.email || "").trim();
    }
    if (!customerEmail && payload.order_id) {
      const { data: orderRow } = await supabase
        .from("orders")
        .select("guest_email")
        .eq("id", payload.order_id)
        .maybeSingle();
      customerEmail = (orderRow?.guest_email || "").trim();
    }
    if (!customerEmail && payload.phone) {
      const digits = payload.phone.replace(/\D/g, "");
      if (digits.length >= 8) customerEmail = `${digits}@temba.temp`;
    }
    if (!customerEmail) {
      throw new Error("Customer email is required (either buyer_email, user_id, order guest_email, or phone must be provided)");
    }

    console.log("Customer email resolved:", customerEmail);

    // ═══════════════════════════════════════════════════════
    // ✅ CREATE ORDER IF NEEDED (Similar to Stripe flow)
    // ═══════════════════════════════════════════════════════
    let finalOrderId = payload.order_id;
    const createOrder = payload.create_order ?? false;
    
    if (createOrder && !finalOrderId && payload.ticket_quantities && payload.payment_method) {
      console.log("🔵 Creating order via Edge Function (bypassing RLS)");
      
      // Convert ticket_lines to ticket_quantities if needed
      let ticketQuantities = payload.ticket_quantities;
      if (!ticketQuantities && payload.ticket_lines) {
        ticketQuantities = {};
        for (const line of payload.ticket_lines) {
          ticketQuantities[line.ticket_type_id] = (ticketQuantities[line.ticket_type_id] || 0) + line.quantity;
        }
      }
      
      if (!ticketQuantities || Object.keys(ticketQuantities).length === 0) {
        throw new Error("ticket_quantities is required when create_order is true");
      }
      
      // Calculate total amount from ticket quantities
      const { data: ticketTypes, error: ticketTypesError } = await supabase
        .from('ticket_types')
        .select('id, price')
        .in('id', Object.keys(ticketQuantities));
      
      if (ticketTypesError) {
        console.error("Failed to fetch ticket types:", ticketTypesError);
        throw new Error(`Failed to fetch ticket types: ${ticketTypesError.message}`);
      }
      
      if (!ticketTypes || ticketTypes.length === 0) {
        throw new Error('Ticket types not found');
      }

      const totalAmount = ticketTypes.reduce((sum, ticket) => {
        const quantity = ticketQuantities[ticket.id] || 0;
        return sum + (ticket.price * quantity);
      }, 0);

      console.log("🔵 Order total calculated:", totalAmount);

      // Several dates -> line_allocations (refused if they don't add up to the billed quantities).
      // One date -> orders.event_date_id, as before.
      let orderEventDateId: string | null = payload.event_date_id || null;
      let orderLines: Array<{ ticket_type_id: string; event_date_id: string | null; quantity: number }> | null = null;
      if (Array.isArray(payload.line_allocations) && payload.line_allocations.length > 0) {
        const checked = await checkLineAllocations(
          supabase,
          payload.event_id,
          ticketQuantities,
          payload.line_allocations,
        );
        if (!checked.ok) {
          throw new Error("Les billets par date ne correspondent pas à la commande");
        }
        if (checked.single) {
          orderEventDateId = checked.single;
        } else {
          orderEventDateId = null;
          orderLines = checked.lines;
        }
      }

      // Create order using service role (bypasses RLS)
      // IMPORTANT: Constraint requires either user_id OR guest_email, not both
      const { data: orderData, error: orderError } = await supabase
        .from('orders')
        .insert({
          user_id: payload.user_id || null,
          event_id: payload.event_id,
          total: totalAmount,
          status: 'AWAITING_PAYMENT',
          payment_method: payload.payment_method,
          ticket_quantities: ticketQuantities,
          event_date_id: orderEventDateId,
          ...(orderLines ? { line_allocations: orderLines } : {}),
          // Only set guest_email if user_id is not provided (guest checkout)
          guest_email: payload.user_id ? null : (payload.buyer_email || null),
          visible_in_history: false,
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
    } else if (!finalOrderId) {
      // If order_id is not provided and create_order is false, warn but continue
      console.warn("⚠️ No order_id provided and create_order is false. Payment will be created without order link.");
    }

    // Candidate code only. Does not change the charged amount.
    // A caller-supplied order is updated only for its buyer or guest token.
    const createdHere = Boolean(createOrder && !payload.order_id && finalOrderId);
    await attachAttributionCode(supabase, finalOrderId, candidateCode, {
      createdInThisRequest: createdHere,
      jwtUserId: createdHere ? null : await buyerIdFromAuthHeader(supabase, req),
      guestToken: createdHere ? null : readGuestToken(req),
    }, {
      eventId: parseAttributionEventId(payload.attribution_event_id),
      capturedAt: parseAttributionCapturedAt(payload.attribution_captured_at),
    });

    // Hold the tickets before anything is sent to the operator, so nobody pays for
    // a seat that is already gone. Same order again (OTP second step) keeps its hold.
    const hold = await holdOrderTickets(supabase, finalOrderId);
    if (!hold.ok) {
      if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
      return new Response(
        JSON.stringify({
          success: false,
          status: "SOLD_OUT",
          code: "SOLD_OUT",
          error: hold.message,
          message: hold.message,
          details: hold.detail,
          order_id: finalOrderId,
        }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    heldOrderId = hold.heldHere ? (finalOrderId ?? null) : null;

    // PHASE 2 (NEEDS APPLY): reconcile the amount with the price the database stamped on the
    // order's tickets (presale included). Without the RPC or stamps this is a no-op.
    if (finalOrderId) {
      const { data: rawQuote, error: quoteError } = await supabase.rpc('get_order_price_quote', { p_order_id: finalOrderId });
      const reconciled = reconcileCharge({
        clientAmount: Number(payload.amount_major),
        mode: payload.price_mode === 'effective' ? 'effective' : undefined,
        quote: quoteError ? null : parseQuote(rawQuote),
        credits: creditsFromPayload(payload.credits_major),
      });
      if (!reconciled.ok) {
        if (heldOrderId) {
          await releaseOrderTickets(supabase, heldOrderId);
          heldOrderId = null;
        }
        if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
        return new Response(
          JSON.stringify({
            success: false,
            status: "PRICE_CHANGED",
            code: "PRICE_CHANGED",
            error: "Le prix des billets a changé. Veuillez actualiser la page.",
            message: "Le prix des billets a changé. Veuillez actualiser la page.",
            order_id: finalOrderId,
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (reconciled.adjusted) {
        console.log("PHASE2 price adjusted", { order: finalOrderId, from: payload.amount_major, to: reconciled.charge });
        payload.amount_major = reconciled.charge;
      }
    }

    // Wallet credits: held on the server for this order before the operator is contacted.
    const creditsMajor = creditsFromPayload(payload.credits_major);
    if (creditsMajor > 0) {
      const credit = await reserveOrderCredits(supabase, req, {
        orderId: finalOrderId,
        userId: payload.user_id ?? null,
        credits: creditsMajor,
        paymentAmountMajor: Number(payload.amount_major),
      });
      if (!credit.ok) {
        if (heldOrderId) {
          await releaseOrderTickets(supabase, heldOrderId);
          heldOrderId = null;
        }
        if (createdHere) await cancelRefusedOrder(supabase, finalOrderId);
        return new Response(
          JSON.stringify({
            success: false,
            status: credit.code,
            code: credit.code,
            error: credit.message,
            message: credit.message,
            order_id: finalOrderId,
          }),
          { status: credit.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      creditsOrderId = finalOrderId ?? null;
    }

    // Create payment record in database first
    const paymentToken = crypto.randomUUID();
    console.log("Creating payment record with token:", paymentToken);
    
    const { data: paymentRecord, error: paymentError } = await supabase
      .from("payments")
      .insert({
        user_id: payload.user_id || null,
        event_id: payload.event_id,
        order_id: finalOrderId || null,  // ✅ CRITICAL: Link payment to order (created or provided)
        amount: payload.amount_major,
        currency: payload.currency,
        status: "pending",
        payment_method: payload.method,
        provider: "pawapay",  // Set provider to pawapay
        token: paymentToken,
        metadata: metaAttribution(req, {
          fbp: payload.fbp,
          fbc: payload.fbc,
          client_user_agent: payload.client_user_agent,
          phone: payload.phone,
          email: customerEmail,
        }),
      })
      .select()
      .single();

    if (paymentError) {
      console.error("Database payment insert error:", paymentError);
      throw new Error(`Failed to create payment record: ${paymentError.message}`);
    }

    console.log("Payment record created:", paymentRecord.id);

    // Prepare pawaPay request
    const baseUrl = req.headers.get("origin") || Deno.env.get("SITE_URL") || "https://temba.com";
    const callbackUrl = `${supabaseUrl}/functions/v1/pawapay-webhook`;
    const returnUrl = payload.return_url || `${baseUrl}/payment/success?order_id=${finalOrderId || ''}&token=${paymentToken}`;
    const cancelUrl = payload.cancel_url || `${baseUrl}/payment/cancelled?order_id=${finalOrderId || ''}`;

    // Map provider names to pawaPay format
    // Based on pawaPay API docs: https://docs.pawapay.io/v2/docs/providers
    // Correct provider code for Orange Money in Burkina Faso is ORANGE_BFA
    const providerMapping: Record<string, string> = {
      'orange': 'ORANGE_BFA',  // Correct format per pawaPay docs
      'orange-money-bf': 'ORANGE_BFA',
      'orange-money': 'ORANGE_BFA',
      'mtn': 'MTN_MOMO_ZMB',  // Example from pawaPay docs (for Zambia)
      'mtn-mobile-money': 'MTN_MOMO_ZMB',
      'moov': 'MOOV_BFA',  // Try MOOV_BFA for Burkina Faso
      'moov-money': 'MOOV_BFA',
      'wave': 'WAVE',
    };

    let pawapayProvider = providerMapping[payload.provider.toLowerCase()] || payload.provider.toUpperCase().replace(/-/g, '_');
    
    console.log("🔍 Provider mapping:", {
      input: payload.provider,
      mapped: pawapayProvider,
      note: "Using pawaPay official provider codes from https://docs.pawapay.io/v2/docs/providers"
    });

    // pawaPay wants digits only: 226 + 8-digit number (e.g. 22675581026).
    // Leading 0s are part of BF numbers (Moov 01/02/03, Orange 04–07) and are kept.
    const formattedPhone = earlyMsisdn;
    if (!formattedPhone) {
      throw new Error("Invalid phone format for pawaPay. Must include country code (e.g., 22675581026)");
    }

    console.log("📞 Formatted phone number for pawaPay:", formattedPhone);

    // Prepare pawaPay API v2 payload
    // According to pawaPay v2 API docs: https://docs.pawapay.io/v2/docs/how_to_start
    // Format matches payout structure but for deposits (receiving payments)
    // Amount should be string, not number or object
    const amountValue = Math.round(payload.amount_major).toString();
    
    // Use the mapped provider (should be ORANGE_BFA for Orange Money in Burkina Faso)
    let finalPaymentMethod = pawapayProvider;

    // pawaPay v2 deposits API payload format
    // Based on official API structure: depositId, amount (string), currency, payer with accountDetails
    // For ORANGE_BFA, preAuthorisationCode is required (OTP from *144*4*6#)
    const pawapayPayload: any = {
      depositId: paymentRecord.id, // Use payment ID as deposit ID
      amount: amountValue, // String format per pawaPay v2 API
      currency: payload.currency, // XOF
      payer: {
        type: "MMO", // Mobile Money Operator (was MSISDN)
        accountDetails: {
          phoneNumber: formattedPhone, // Phone in digits only (e.g., 22675581026)
          provider: finalPaymentMethod // e.g., ORANGE_BFA
        }
      }
    };
    
    // Pre-authorization code handling (v2):
    // ORANGE_BFA requires PREAUTH; collect OTP first or use Payment Page.
    const otpCode = payload.preAuthorisationCode || payload.pre_authorisation_code || payload.otpCode;
    const requiresOtp = finalPaymentMethod === 'ORANGE_BFA';
    if (requiresOtp && !otpCode) {
      // Prompt client to collect OTP via USSD with amount
      // Only a prompt: the app sends a second request (new order) with the OTP, which
      // holds the tickets again. Holding now would let a buyer block their own last seat.
      if (heldOrderId) {
        await releaseOrderTickets(supabase, heldOrderId);
        heldOrderId = null;
      }
      if (creditsOrderId) {
        await releaseOrderCredits(supabase, creditsOrderId);
        creditsOrderId = null;
      }
      return new Response(
        JSON.stringify({
          status: "PRE_AUTH_REQUIRED",
          requires_otp: true,
          message: "Orange Money (BF) requiert un code OTP.",
          provider: finalPaymentMethod,
          instructions: {
            ussd_code_template: "*144*4*6*{amount}#",
            amount: amountValue,
            currency: payload.currency
          }
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    if (otpCode) {
      pawapayPayload.preAuthorisationCode = otpCode;
      console.log("✅ Pre-authorization code provided:", otpCode.substring(0, 2) + "****");
    }
    
    // Note: pawaPay v2 deposits API does NOT support:
    // - 'description' field (must be removed)
    // - 'callbackUrl' field (must be configured in dashboard, not sent in request)
    // Callback URL should be set in pawaPay Dashboard, not in the request body

    console.log("🔒 Calling pawaPay API - Payment ID:", paymentRecord.id);
    console.log("📤 pawaPay Request Payload:", JSON.stringify(pawapayPayload, null, 2));

    // Use pawaPay API (production or sandbox)
    // According to official docs: https://docs.pawapay.io/v2/docs/how_to_start
    // Base URLs:
    // - Sandbox: https://api.sandbox.pawapay.io/
    // - Production: https://api.pawapay.io/
    // We use v2 API for deposits (receiving payments)
    const apiVersion = "v2";  // pawaPay uses v2 API
    const pawapayApiUrl = pawapayMode === "production" 
      ? `https://api.pawapay.io/${apiVersion}/deposits`  // Changed from .cloud to .io and /payments to /deposits
      : `https://api.sandbox.pawapay.io/${apiVersion}/deposits`;
    
    console.log("🔗 pawaPay API endpoint:", pawapayApiUrl, `(API version: ${apiVersion} per official docs)`);

    console.log("🚀 Using pawaPay API:", pawapayApiUrl, "Mode:", pawapayMode);

    // Prepare headers
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${pawapayApiKey}`,
    };

    // Call pawaPay API
    // From here the operator may have the request: keep the hold (webhook / safety net decide).
    const heldBeforeProvider = heldOrderId;
    heldOrderId = null;
    const creditsBeforeProvider = creditsOrderId;
    creditsOrderId = null;
    const pawapayResponse = await fetch(pawapayApiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(pawapayPayload)
    });

    const responseText = await pawapayResponse.text();
    console.log("📡 pawaPay API Response:", {
      status: pawapayResponse.status,
      statusText: pawapayResponse.statusText,
      headers: Object.fromEntries(pawapayResponse.headers.entries()),
      body: responseText.substring(0, 500) // First 500 chars for logging
    });

    let responseData;
    try {
      responseData = JSON.parse(responseText);
    } catch (parseError) {
      console.error("Failed to parse pawaPay response:", parseError);
      throw new Error(`Invalid response from pawaPay: ${responseText}`);
    }

    console.log("📥 pawaPay parsed response:", JSON.stringify(responseData, null, 2));

    // pawaPay v2 API returns depositId and status on success
    // Try multiple possible field names and nested structures
    const transactionId = 
      responseData.depositId || 
      responseData.deposit_id || 
      responseData.data?.depositId ||
      responseData.data?.deposit_id ||
      responseData.transactionId || 
      responseData.transaction_id ||
      responseData.id ||
      responseData.data?.id;

    console.log("🔍 Extracted transaction ID:", {
      transactionId,
      hasDepositId: !!responseData.depositId,
      hasDeposit_id: !!responseData.deposit_id,
      hasData: !!responseData.data,
      dataDepositId: responseData.data?.depositId,
      fullResponseKeys: Object.keys(responseData)
    });

    const initiation = classifyInitiation(pawapayResponse.ok, responseData);

    if (pawapayResponse.ok && transactionId && initiation.kind === "rejected") {
      // REJECTED at initiation: nothing reached the phone. Close the payment now
      // instead of leaving it pending (buyers used to wait on a spinner forever).
      console.error("❌ pawaPay rejected deposit:", {
        payment_id: paymentRecord.id,
        provider: finalPaymentMethod,
        failureCode: initiation.failureCode,
        failureMessage: initiation.failureMessage,
      });
      await supabase
        .from("payments")
        .update({
          status: "failed",
          transaction_id: transactionId,
          failed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ipn_data: { initiation: { status: initiation.status, provider: finalPaymentMethod, failureReason: responseData.failureReason ?? null } },
        })
        .eq("id", paymentRecord.id);
      // The operator refused the request: no money moved, give the tickets back.
      if (heldBeforeProvider) await releaseOrderTickets(supabase, heldBeforeProvider);
      if (creditsBeforeProvider) await releaseOrderCredits(supabase, creditsBeforeProvider);
      return new Response(
        JSON.stringify({
          status: "ERROR",
          error_code: initiation.failureCode,
          message: frenchFailureMessage(initiation.failureCode),
          payment_id: paymentRecord.id,
          order_id: finalOrderId,
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (pawapayResponse.ok && transactionId) {
      // Map provider status (ACCEPTED, SUBMITTED, COMPLETED, FAILED) to our allowed statuses
      const providerStatus = (responseData.status || "").toUpperCase();
      let normalizedStatus: "pending" | "completed" | "failed" = "pending";

      if (providerStatus === "COMPLETED") {
        normalizedStatus = "completed";
      } else if (providerStatus === "FAILED") {
        normalizedStatus = "failed";
      } else {
        // ACCEPTED or SUBMITTED (or anything else) => keep as pending until webhook/verification completes
        normalizedStatus = "pending";
      }

      // Update payment record with pawaPay transaction ID
      const { error: updateError } = await supabase
        .from("payments")
        .update({
          transaction_id: transactionId,
          status: normalizedStatus,
          updated_at: new Date().toISOString()
        })
        .eq("id", paymentRecord.id)
        // A fast callback may already have completed this row (pawapay-webhook matches on id).
        .eq("status", "pending");

      if (updateError) {
        console.error("❌ Failed to update payment with transaction ID:", updateError);
        throw new Error(`Failed to update payment record: ${updateError.message}`);
      }

      console.log("✅ pawaPay deposit created:", {
        payment_id: paymentRecord.id,
        transaction_id: transactionId,
        transaction_id_length: transactionId?.length,
        provider_status: providerStatus,
        normalized_status: normalizedStatus,
        sent_depositId: pawapayPayload.depositId,
        received_depositId: transactionId
      });

      // ── Schedule QStash safety net at T+10 min ────────────────────────────
      // If the PawaPay webhook never arrives, check-pawapay-status will poll the
      // PawaPay API and finalize the order. dedup ID prevents double-scheduling.
      if (normalizedStatus === "pending") {
        const checkUrl       = `${Deno.env.get("SUPABASE_URL")}/functions/v1/check-pawapay-status`;
        const finalizeSecret = Deno.env.get("FINALIZE_ORDER_SECRET") ?? "";
        const anonKey        = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

        const scheduled = await qstashPublish(
          checkUrl,
          { payment_id: paymentRecord.id, deposit_id: transactionId },
          {
            dedupId: `pawapay-check-${paymentRecord.id}`,
            delay: 600, // 10 minutes
            retries: 4, // T+10→T+30→T+2h→T+24h
            forwardHeaders: {
              "X-Finalize-Secret": finalizeSecret,
              Authorization: `Bearer ${anonKey}`,
            },
          }
        );
        console.log("[create-pawapay-payment] safety net scheduled:", scheduled);
      }

      // SUCCESS: Return deposit info (no redirect URL from deposits)
      return new Response(
        JSON.stringify({
          payment_id: paymentRecord.id,
          deposit_id: transactionId,
          order_id: finalOrderId,  // ✅ Include order_id (created or provided)
          order_created: createOrder && !payload.order_id,  // ✅ Indicate if order was created
          status: responseData.status // ACCEPTED | REJECTED | DUPLICATE_IGNORED | COMPLETED (webhook/poll will finalize)
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } else {
      // No redirect expectations from deposits; if we reach here, return structured error

      // Don't delete payment record - keep for debugging
      // Update status to failed for reference
      await supabase
        .from("payments")
        .update({
          status: "failed",
          // payments has no error_message column; writing it made this whole update fail
          // and left the row pending. ipn_data (jsonb) keeps pawaPay's answer for support.
          failed_at: new Date().toISOString(),
          ipn_data: { initiation: { http_status: pawapayResponse.status, provider: finalPaymentMethod, response: responseData } },
          updated_at: new Date().toISOString()
        })
        .eq("id", paymentRecord.id);
      // The operator refused the request: no money moved, give the tickets back.
      if (heldBeforeProvider) await releaseOrderTickets(supabase, heldBeforeProvider);
      if (creditsBeforeProvider) await releaseOrderCredits(supabase, creditsBeforeProvider);
      // HARD_ERROR: Extract detailed error information
      const errorMessage = responseData.message || 
                          responseData.error?.message || 
                          responseData.error || 
                          responseData.failureReason?.failureMessage ||
                          responseData.errors?.map((e: any) => e.message || e).join(", ") ||
                          "Payment could not be created. Please try again.";
      
      // Log FULL request details for support ticket
      console.error("❌ pawaPay API error response:", {
        status: pawapayResponse.status,
        statusText: pawapayResponse.statusText,
        responseData: responseData,
        fullResponse: responseText,
        requestPayload: pawapayPayload,
        endpoint: pawapayApiUrl,
        headers: Object.keys(headers)
      });
      
      // For UNKNOWN_ERROR, provide helpful guidance
      if (responseData.failureReason?.failureCode === "UNKNOWN_ERROR") {
        console.error("⚠️ UNKNOWN_ERROR from pawaPay - Common causes:");
        console.error("1. Account not fully activated/KYC not completed");
        console.error("2. Webhook URL not configured in pawaPay dashboard");
        console.error("3. Wrong API endpoint version");
        console.error("4. Wrong payment method format");
        console.error("5. Missing or invalid API credentials");
        console.error("💡 Contact pawaPay support with this payment ID:", paymentRecord.id);
      }
      
      // Return structured error response
      return new Response(
        JSON.stringify({
          status: "ERROR",
          error_code: responseData.failureReason?.failureCode ?? null,
          // Buyers see this text: French for known pawaPay codes, raw text otherwise.
          message: responseData.failureReason?.failureCode ? frenchFailureMessage(responseData.failureReason.failureCode) : errorMessage
        }),
        { 
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        }
      );
    }

  } catch (error) {
    console.error("Payment creation error:", error);
    if (heldOrderId) {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      await releaseOrderTickets(sb, heldOrderId);
    }
    if (creditsOrderId) {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      await releaseOrderCredits(sb, creditsOrderId);
    }
    
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message || "Failed to create payment",
        details: error.stack || null
      }),
      { 
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      }
    );
  }
});

