
CREATE TABLE public.sofia_quality_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  user_id uuid NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  experiment_group text NULL,
  score numeric NULL,
  quality_band text NULL,
  repeated_questions_detected integer NOT NULL DEFAULT 0,
  repeated_questions_avoided integer NOT NULL DEFAULT 0,
  unnecessary_questions integer NOT NULL DEFAULT 0,
  estimated_turns_saved integer NOT NULL DEFAULT 0,
  guidance_used boolean NOT NULL DEFAULT false,
  hints_consumed integer NOT NULL DEFAULT 0,
  conversation_steps integer NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_sofia_quality_events_shop_created
  ON public.sofia_quality_events (shop_id, created_at DESC);
CREATE INDEX idx_sofia_quality_events_event_created
  ON public.sofia_quality_events (event_name, created_at DESC);
CREATE INDEX idx_sofia_quality_events_group_created
  ON public.sofia_quality_events (experiment_group, created_at DESC);

GRANT SELECT ON public.sofia_quality_events TO authenticated;
GRANT ALL ON public.sofia_quality_events TO service_role;

ALTER TABLE public.sofia_quality_events ENABLE ROW LEVEL SECURITY;

-- Shop owners/admins can read their own shop events
CREATE POLICY "Shop staff read own quality events"
  ON public.sofia_quality_events
  FOR SELECT
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()));

-- Super admins can read all aggregated events
CREATE POLICY "Super admins read all quality events"
  ON public.sofia_quality_events
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));

-- No INSERT/UPDATE/DELETE policies: only service_role (which bypasses RLS) can write.
