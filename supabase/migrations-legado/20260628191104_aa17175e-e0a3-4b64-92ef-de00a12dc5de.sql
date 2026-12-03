-- PR-019: Sofia Quality Events — analytics enrichment + retention.

ALTER TABLE public.sofia_quality_events
  ADD COLUMN IF NOT EXISTS intent text,
  ADD COLUMN IF NOT EXISTS journey_stage text,
  ADD COLUMN IF NOT EXISTS persona text,
  ADD COLUMN IF NOT EXISTS source text DEFAULT 'sofia_chat';

-- CHECK constraints limited to known Sofia values (PR-011). NULL allowed.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_intent_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_intent_check
      CHECK (intent IS NULL OR intent IN (
        'book_appointment','reschedule_appointment','cancel_appointment',
        'check_availability','ask_price','ask_services','ask_professional',
        'ask_location','ask_hours','ask_promotion','loyalty','payment',
        'human_handoff','complaint','review','unknown'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_journey_stage_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_journey_stage_check
      CHECK (journey_stage IS NULL OR journey_stage IN (
        'new_contact','identified_client','selecting_service','selecting_professional',
        'selecting_time','confirming_booking','booking_created','post_booking',
        'support','handoff'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_source_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_source_check
      CHECK (source IS NULL OR source IN ('sofia_chat','sofia_whatsapp','sofia_test'));
  END IF;
END $$;

-- Indexes for top intent / top journey aggregations.
CREATE INDEX IF NOT EXISTS idx_sqe_shop_intent_created
  ON public.sofia_quality_events (shop_id, intent, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sqe_shop_journey_created
  ON public.sofia_quality_events (shop_id, journey_stage, created_at DESC);

-- Retention: remove events older than N days (default 90). service_role only.
CREATE OR REPLACE FUNCTION public.cleanup_sofia_quality_events(retention_days integer DEFAULT 90)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 90));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_quality_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_quality_events(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cleanup_sofia_quality_events(integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_quality_events(integer) TO service_role;