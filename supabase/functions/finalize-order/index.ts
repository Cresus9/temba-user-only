// deno-lint-ignore-file no-explicit-any
/**
 * finalize-order
 *
 * Called by QStash (from stripe-webhook or pawapay-webhook).
 * Runs admin_finalize_payment RPC to create tickets and complete the order.
 * Returns 5xx on failure — QStash will retry up to 5×.
 *
 * Auth: X-Finalize-Secret, or Authorization: Bearer <service role>.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import {
  verifyFinalizeAuth,
  redisSet,
  paymentStatusKey,
  PAYMENT_STATUS_TTL,
} from "../_shared/upstash.ts";
import { notifyWhatsAppAdapter } from "../_shared/whatsappAdapter.ts";
import { sendMetaPurchase } from "../_shared/metaCapi.ts";
import { sendTicketEmailForPayment } from "../_shared/ticketEmail.ts";
import { runWhatsAppTickets } from "../_shared/whatsappTickets.ts";
import { stampTicketVisitDates } from "../_shared/ticketLines.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * Safety net for the orders trigger that writes the reward ledger in the
 * same transaction as admin_finalize_payment. Idempotent. Never fails the
 * ticket email or the finalize response. No-op when the order has no code.
 */
async function recordAttributionIfPresent(supabase: any, orderId: string | null | undefined) {
  if (!orderId) return;
  try {
    const { data, error } = await supabase
      .from("orders")
      .select("attribution_status")
      .eq("id", orderId)
      .maybeSingle();
    if (error || data?.attribution_status !== "attributed") return;
    const { error: rewardErr } = await supabase.rpc("record_order_rewards", {
      p_order_id: orderId,
    });
    if (rewardErr) console.warn("[finalize-order] attribution:", rewardErr.message);
  } catch (err) {
    const message = err instanceof Error ? err.message : "skipped";
    console.warn("[finalize-order] attribution:", message);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });

  // ── Auth check ────────────────────────────────────────────────────────────
  if (!(await verifyFinalizeAuth(req))) {
    console.error("[finalize-order] unauthorized");
    return json({ error: "Unauthorized" }, 401);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    const body = await req.json();
    const { payment_id, provider } = body as { payment_id: string; provider?: string };

    if (!payment_id) {
      return json({ error: "payment_id is required" }, 400);
    }

    // Email-only mode (backup payment paths): send the ticket email if not sent yet.
    // No RPC, no legacy WhatsApp adapter, no Meta. sendTicketEmailForPayment is
    // idempotent and returns early unless the order is COMPLETED with tickets.
    // The WhatsApp ticket send is also idempotent (one row per order).
    if ((body as any)?.email_only === true) {
      try {
        await sendTicketEmailForPayment(supabase, payment_id);
      } catch (emailErr) {
        console.error("[finalize-order] ticket email (email_only):", emailErr);
      }
      await runWhatsAppTickets(supabase, payment_id); // never throws; no-op unless configured and a phone resolves
      return json({ ok: true, note: "email only" });
    }

    console.log("[finalize-order] processing:", payment_id, "provider:", provider);

    // ── Idempotency guard: check order status before calling RPC ─────────
    const { data: payment, error: fetchErr } = await supabase
      .from("payments")
      .select("id, status, order_id")
      .eq("id", payment_id)
      .maybeSingle();

    if (fetchErr || !payment) {
      console.error("[finalize-order] payment not found:", payment_id, fetchErr);
      // Return 5xx → QStash will retry
      return json({ error: "Payment not found" }, 500);
    }

    if (payment.order_id) {
      const { data: order } = await supabase
        .from("orders")
        .select("status")
        .eq("id", payment.order_id)
        .maybeSingle();

      if (order?.status === "COMPLETED") {
        console.log("[finalize-order] order already completed, skipping:", payment.order_id);
        try {
          await stampTicketVisitDates(supabase, payment.order_id);
        } catch (stampErr) {
          console.error("[finalize-order] visit date stamp:", stampErr);
        }
        await redisSet(paymentStatusKey(payment_id), "finalized", PAYMENT_STATUS_TTL);
        if (provider !== "stripe") {
          await notifyWhatsAppAdapter({
            payment_id,
            order_id: payment.order_id,
            status: "completed",
          });
        }
        await sendMetaPurchase(supabase, payment_id);
        await recordAttributionIfPresent(supabase, payment.order_id);
        try {
          await sendTicketEmailForPayment(supabase, payment_id);
        } catch (emailErr) {
          console.error("[finalize-order] ticket email:", emailErr);
        }
        await runWhatsAppTickets(supabase, payment_id);
        return json({ ok: true, note: "already finalized" });
      }
    }

    // ── Call the idempotent finalization RPC ──────────────────────────────
    const { error: rpcErr } = await supabase.rpc("admin_finalize_payment", {
      p_payment_id: payment_id,
    });

    if (rpcErr) {
      console.error("[finalize-order] RPC error:", rpcErr);
      // Return 5xx so QStash retries
      return json({ error: rpcErr.message }, 500);
    }

    if (payment.order_id) {
      try {
        await stampTicketVisitDates(supabase, payment.order_id);
      } catch (stampErr) {
        console.error("[finalize-order] visit date stamp:", stampErr);
      }
    }

    // ── Mark finalized in Redis ───────────────────────────────────────────
    await redisSet(paymentStatusKey(payment_id), "finalized", PAYMENT_STATUS_TTL);

    if (provider !== "stripe") {
      await notifyWhatsAppAdapter({
        payment_id,
        order_id: payment.order_id,
        status: "completed",
      });
    }

    await sendMetaPurchase(supabase, payment_id);
    await recordAttributionIfPresent(supabase, payment.order_id);
    try {
      await sendTicketEmailForPayment(supabase, payment_id);
    } catch (emailErr) {
      console.error("[finalize-order] ticket email:", emailErr);
    }
    await runWhatsAppTickets(supabase, payment_id);
    console.log("[finalize-order] finalized:", payment_id);
    return json({ ok: true, payment_id });

  } catch (err: any) {
    console.error("[finalize-order] uncaught error:", err);
    // 5xx causes QStash to retry
    return json({ error: err?.message ?? "Internal error" }, 500);
  }
});
