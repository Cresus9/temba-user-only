-- Per-date ticket tiers (NB: prepared only, NOT applied).
-- Safe rollout order:
--   1. Apply PART A (DDL), then PART B (Bobo Ambiance data link).
--   2. Merge the web PR (temba-user-only) -> Netlify auto-deploys.
--   3. Merge the mobile PR (temba-mobile-update1) + publish the production EAS OTA.
-- The web/mobile PRs select ticket_types.event_date_id, so PART A must run BEFORE they are merged.

-- =====================================================================
-- PART A: DDL (additive, nullable column -> backwards compatible)
-- =====================================================================
ALTER TABLE public.ticket_types
  ADD COLUMN IF NOT EXISTS event_date_id uuid REFERENCES public.event_dates(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ticket_types_event_date_id
  ON public.ticket_types(event_date_id);

COMMENT ON COLUMN public.ticket_types.event_date_id IS
  'Optional event_dates.id scoping this ticket tier to a single session/date; NULL means valid for all event dates.';

-- =====================================================================
-- PART B: data link for Festival Bobo Ambiance – 5e édition
--   event f0c41a75-0814-48f8-94b8-a53fe035a838
--   Run right after PART A.
-- =====================================================================
-- Jour 1 — 26 déc. (2 000 F) -> 2026-12-26
UPDATE public.ticket_types
   SET event_date_id = 'bbf3fd25-5248-43f8-b8ff-cd34598f5934'
 WHERE id = 'ee97fb2f-0433-4bca-a84d-882aa08725ad'
   AND event_id = 'f0c41a75-0814-48f8-94b8-a53fe035a838';

-- Jour 2 — 27 déc. (5 000 F) -> 2026-12-27
UPDATE public.ticket_types
   SET event_date_id = '8d6780f8-de80-46a7-86f3-06f71dd53817'
 WHERE id = '02375569-6b31-4651-b896-251b4bbdc79c'
   AND event_id = 'f0c41a75-0814-48f8-94b8-a53fe035a838';

-- Verification (read-only):
-- SELECT id, name, price, sales_enabled, event_date_id
--   FROM public.ticket_types
--  WHERE event_id = 'f0c41a75-0814-48f8-94b8-a53fe035a838'
--  ORDER BY price;
