-- Per-order ticket link for the WhatsApp « Voir mes billets » button: https://tembas.com/t/<token>
-- Applied to production on 2026-12-16 (Thierry approved "apply").
--
-- Additive only. Nothing existing changes (guest_orders, orders, tickets, ticket_details untouched).
--   * token      : 32 random bytes, base64url (43 chars). Kept so a resend reuses the same link.
--   * token_hash : sha256 hex of token. Every lookup goes through the hash.
--   * one active link per order (partial unique index); revoke = set revoked_at, rotate = revoke + insert.
-- RLS on, no policies, no grants: only the service role (edge functions ticket-link, finalize-order) reads it.
--
-- Idempotent (IF NOT EXISTS everywhere). Rollback: supabase/rollback/20261216090000_ticket_links.down.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.ticket_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  token           text NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
  token_hash      text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  purpose         text NOT NULL DEFAULT 'whatsapp',
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  revoked_at      timestamptz,
  revoked_reason  text,
  last_opened_at  timestamptz,
  open_count      integer NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS ticket_links_one_active_per_order
  ON public.ticket_links (order_id) WHERE revoked_at IS NULL;

ALTER TABLE public.ticket_links ENABLE ROW LEVEL SECURITY;
-- No policy on purpose.
REVOKE ALL ON public.ticket_links FROM PUBLIC, anon, authenticated;

COMMIT;
