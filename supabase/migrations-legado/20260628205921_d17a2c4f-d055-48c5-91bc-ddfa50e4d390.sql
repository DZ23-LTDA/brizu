-- PR-032: Sofia Relationship Engine — Relationship Hint Persistence

CREATE TABLE public.sofia_relationship_hint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  hint_type text NOT NULL,
  priority text NOT NULL,
  score numeric NOT NULL DEFAULT 0,
  confidence numeric NOT NULL DEFAULT 0,
  suggested_moment text NOT NULL,
  should_act_now boolean NOT NULL DEFAULT false,
  reason_code text NULL,
  source text NOT NULL DEFAULT 'sofia_relationship_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srhe_event_chk CHECK (event_name IN (
    'relationship_hint_generated','relationship_hint_skipped'
  )),
  CONSTRAINT srhe_hint_type_chk CHECK (hint_type IN (
    'reengage_client','thank_loyal_client','invite_loyalty','ask_feedback',
    'suggest_return_visit','birthday_care','vip_attention','human_follow_up','unknown'
  )),
  CONSTRAINT srhe_priority_chk CHECK (priority IN ('low','medium','high','critical')),
  CONSTRAINT srhe_moment_chk CHECK (suggested_moment IN (
    'now','after_booking','post_service','later','never'
  )),
  CONSTRAINT srhe_score_chk CHECK (score >= 0 AND score <= 100),
  CONSTRAINT srhe_conf_chk CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT srhe_thread_len CHECK (thread_id IS NULL OR length(thread_id) <= 128),
  CONSTRAINT srhe_reason_len CHECK (reason_code IS NULL OR length(reason_code) <= 64),
  CONSTRAINT srhe_source_len CHECK (length(source) <= 64)
);

GRANT SELECT ON public.sofia_relationship_hint_events TO authenticated;
GRANT ALL ON public.sofia_relationship_hint_events TO service_role;

ALTER TABLE public.sofia_relationship_hint_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop owners/staff read own relationship hint events"
  ON public.sofia_relationship_hint_events
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX srhe_shop_created_idx
  ON public.sofia_relationship_hint_events (shop_id, created_at DESC);
CREATE INDEX srhe_shop_type_created_idx
  ON public.sofia_relationship_hint_events (shop_id, hint_type, created_at DESC);
CREATE INDEX srhe_shop_event_created_idx
  ON public.sofia_relationship_hint_events (shop_id, event_name, created_at DESC);
CREATE INDEX srhe_shop_priority_created_idx
  ON public.sofia_relationship_hint_events (shop_id, priority, created_at DESC);

-- Retention helper
CREATE OR REPLACE FUNCTION public.cleanup_sofia_relationship_hint_events(
  retention_days integer DEFAULT 180
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 180));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_relationship_hint_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- Daily cron (same pattern as cleanup_sofia_relationship_health_daily, 04:35 UTC)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('cleanup_sofia_relationship_hint_events_daily')
      WHERE EXISTS (
        SELECT 1 FROM cron.job WHERE jobname = 'cleanup_sofia_relationship_hint_events_daily'
      );
    PERFORM cron.schedule(
      'cleanup_sofia_relationship_hint_events_daily',
      '35 4 * * *',
      $cron$SELECT public.cleanup_sofia_relationship_hint_events(180);$cron$
    );
  END IF;
END $$;