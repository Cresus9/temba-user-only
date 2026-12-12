// deno-lint-ignore-file no-explicit-any
/**
 * check-pawapay-status
 *
 * QStash safety net — runs T+10 min after create-pawapay-payment.
 * If the PawaPay webhook already arrived (Redis key exists), this is a no-op.
 * Otherwise it polls the PawaPay API and, if the payment is terminal,
 * updates the DB and enqueues finalize-order.
 *
 * Auth: X-Finalize-Secret header (forwarded by QStash).
 * On 5xx QStash retries: T+10 min → T+30 min → T+2 h → T+24 h (4 retries).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.3";
import {
  verifyFinalizeSecret,
  redisGet,
  redisSetNx,
  redisSet,
  qstashPublish,
  webhookDedupKey,
  paymentStatusKey,
  PAYMENT_STATUS_TTL,
  WEBHOOK_DEDUP_TTL,
} from "../_shared/upstash.ts";
import { stampTicketVisitDates } from "../_shared/ticketLines.ts";
import { isFinalDepositStatus, readDepositStatus } from "../_shared/pawapayDeposit.ts";
import { withStoredPawaPayFailure } from "../_shared/pawapayFailureReason.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const PAWAPAY_BASE: Record<string, string> = {
  production: "https://api.pawapay.io",
  sandbox:    "https://api.sandbox.pawapay.io",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });

  if (!verifyFinalizeSecret(req)) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabaseUrl    = Deno.env.get("SUPABASE_URL")!;
  const serviceKey     = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey        = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const finalizeSecret = Deno.env.get("FINALIZE_ORDER_SECRET") ?? "";
  const pawapayKey     = Deno.env.get("PAWAPAY_API_KEY");
  const mode           = Deno.env.get("PAWAPAY_MODE") ?? "production";
  const finalizeUrl    = `${supabaseUrl}/functions/v1/finalize-order`;

  if (!pawapayKey) {
    console.error("[check-pawapay-status] PAWAPAY_API_KEY not set");
    return json({ error: "PAWAPAY_API_KEY not set" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceKey);

  try {
    const body = await req.json();
    const { payment_id, deposit_id } = body as { payment_id: string; deposit_id: string };

    if (!payment_id || !deposit_id) {
      return json({ error: "payment_id and deposit_id are required" }, 400);
    }

    console.log("[check-pawapay-status] checking:", { payment_id, deposit_id });

    // ── 1. Fast path: webhook already arrived via Redis ───────────────────
    const statusKey = paymentStatusKey(payment_id);
    const cached    = await redisGet(statusKey);

    if (cached && cached !== "pending") {
      console.log("[check-pawapay-status] webhook already processed, status:", cached);
      return json({ ok: true, note: "webhook already handled", status: cached });
    }

    // ── 2. Check dedup key — if webhook arrived but Redis missed ─────────
    const dedupKey    = webhookDedupKey("pawapay", deposit_id);
    const dedupExists = await redisGet(dedupKey);

    if (dedupExists) {
      console.log("[check-pawapay-status] dedup key found, webhook processed");
      return json({ ok: true, note: "webhook already handled via dedup" });
    }

    // ── 3. Poll PawaPay API ───────────────────────────────────────────────
    const baseUrl = PAWAPAY_BASE[mode] ?? PAWAPAY_BASE.production;
    const apiRes  = await fetch(`${baseUrl}/deposits/${deposit_id}`, {
      headers: {
        Authorization: `Bearer ${pawapayKey}`,
        "Content-Type": "application/json",
      },
    });

    if (!apiRes.ok) {
      console.error("[check-pawapay-status] PawaPay API error:", apiRes.status);
      // Return 5xx → QStash retries
      return json({ error: `PawaPay API ${apiRes.status}` }, 500);
    }

    const apiBody = await apiRes.json();
    // v2 wraps the deposit: { status: "FOUND", data: { status: "COMPLETED" } }.
    // Reading the top-level status gave "FOUND", so this safety net never closed anything.
    const { found, status: apiStatus, failureCode, failureMessage } = readDepositStatus(apiBody);

    console.log("[check-pawapay-status] PawaPay status:", { found, apiStatus, failureCode, failureMessage });

    // ACCEPTED / PROCESSING / IN_RECONCILIATION are not final: retry later.
    if (!isFinalDepositStatus(apiStatus)) {
      console.log("[check-pawapay-status] still pending, will retry");
      return json({ note: "still pending" }, 500);
    }

    // ── 5. Terminal status. A failure is cached only after the paid row accepts it.
    const normalized = apiStatus === "COMPLETED" ? "completed" : "failed";

    // ── 6. Update payment in DB ──────────────────────────────────────────
    const updateFields: any = {
      status: normalized,
      updated_at: new Date().toISOString(),
    };
    if (normalized === "completed") updateFields.completed_at = new Date().toISOString();
    if (normalized === "failed")    updateFields.failed_at    = new Date().toISOString();

    let paymentQuery = supabase.from("payments").update(updateFields).eq("id", payment_id);
    if (normalized === "failed") {
      paymentQuery = paymentQuery.not("status", "in", "(completed,COMPLETED,paid,PAID)");
    }
    const { data: updatedPayments, error: paymentUpdateErr } = await paymentQuery.select("id, order_id, ipn_data");
    if (paymentUpdateErr) {
      console.error("[check-pawapay-status] payment update failed", paymentUpdateErr.message);
      return json({ error: paymentUpdateErr.message }, 500);
    }
    if (normalized === "failed" && !updatedPayments?.length) {
      console.log("[check-pawapay-status] refused to downgrade a completed payment", payment_id);
      await redisSet(statusKey, "completed", PAYMENT_STATUS_TTL);
      return json({ ok: true, status: "completed", note: "kept completed payment" });
    }

    await redisSetNx(dedupKey, normalized, WEBHOOK_DEDUP_TTL);
    await redisSet(statusKey, normalized, PAYMENT_STATUS_TTL);

    if (normalized === "failed") {
      // Keep why pawaPay refused it (payments.ipn_data.failure), like pawapay-webhook,
      // so verify-pawapay-payment can show the buyer the exact French reason.
      // Best effort: never blocks closing the payment. Skipped if a failure is already stored.
      try {
        const currentIpn = updatedPayments?.[0]?.ipn_data;
        const nextIpn = withStoredPawaPayFailure(
          currentIpn,
          { failureCode: failureCode ?? null, failureMessage: failureMessage ?? null },
          "check-pawapay-status",
          apiStatus,
        );
        if (nextIpn !== currentIpn) {
          const { error: ipnErr } = await supabase
            .from("payments")
            .update({ ipn_data: nextIpn })
            .eq("id", payment_id)
            .eq("status", "failed");
          if (ipnErr) console.warn("[check-pawapay-status] could not store failure reason", ipnErr.message);
        }
      } catch (storeErr) {
        console.warn("[check-pawapay-status] could not store failure reason", storeErr);
      }

      const orderId = updatedPayments?.[0]?.order_id;
      if (orderId) {
        const { data: cancelled, error: orderErr } = await supabase
          .from("orders")
          .update({ status: "CANCELLED", visible_in_history: false, updated_at: new Date().toISOString() })
          .eq("id", orderId)
          .not("status", "in", "(COMPLETED,paid,PAID)")
          .select("id");
        if (orderErr) console.error("[check-pawapay-status] order cancel failed", orderErr.message);
        else if (!cancelled?.length) console.log("[check-pawapay-status] kept completed order", orderId);
      }
      return json({ ok: true, status: "failed" });
    }

    // ── 7. Enqueue finalize-order (same dedup ID as pawapay-webhook) ──────
    const queued = await qstashPublish(
      finalizeUrl,
      { payment_id, provider: "pawapay" },
      {
        dedupId: `pawapay-finalize-${payment_id}`,
        retries: 5,
        forwardHeaders: {
          "X-Finalize-Secret": finalizeSecret,
          Authorization: `Bearer ${anonKey}`,
        },
      }
    );

    if (!queued) {
      // Sync fallback: try RPC directly
      const { error: rpcErr } = await supabase.rpc("admin_finalize_payment", { p_payment_id: payment_id });
      if (rpcErr) {
        console.error("[check-pawapay-status] RPC fallback error:", rpcErr);
        // Both QStash and direct RPC failed — upsert a durable job so
        // process-finalize-jobs can pick it up on the next schedule run.
        const { error: jobErr } = await supabase
          .from("payment_finalize_jobs")
          .upsert(
            {
              payment_id,
              provider: "pawapay",
              status: "pending",
              last_error: rpcErr.message,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "payment_id", ignoreDuplicates: false }
          );
        if (jobErr) {
          console.error("[check-pawapay-status] Failed to queue finalize job:", jobErr);
        } else {
          console.log("[check-pawapay-status] Finalize job queued for:", payment_id);
        }
        // Return 5xx → QStash retries this safety-net function too
        return json({ error: rpcErr.message }, 500);
      }
      const orderId = updatedPayments?.[0]?.order_id;
      if (orderId) {
        try {
          await stampTicketVisitDates(supabase, orderId);
        } catch (stampErr) {
          console.error("[check-pawapay-status] visit date stamp:", stampErr);
        }
      }
    }

    console.log("[check-pawapay-status] resolved:", payment_id, normalized, queued ? "queued" : "synced");
    return json({ ok: true, status: normalized, queued });

  } catch (err: any) {
    console.error("[check-pawapay-status] error:", err);
    return json({ error: err?.message ?? "Internal error" }, 500);
  }
});
