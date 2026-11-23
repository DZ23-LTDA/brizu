
-- 1) Table
CREATE TABLE IF NOT EXISTS public.sales_hint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  opportunity_id uuid NULL REFERENCES public.sofia_opportunities(id) ON DELETE SET NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  opportunity_type text NOT NULL,
  score numeric NOT NULL DEFAULT 0,
  confidence numeric NOT NULL DEFAULT 0,
  suggested_moment text NOT NULL,
  should_offer_now boolean NOT NULL DEFAULT false,
  applied boolean NOT NULL DEFAULT false,
  skipped_reason text NULL,
  source text NOT NULL DEFAULT 'sofia_sales_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_hint_events_event_chk CHECK (event_name IN ('sales_hint_generated','sales_hint_applied','sales_hint_skipped')),
  CONSTRAINT sales_hint_events_type_chk CHECK (opportunity_type IN ('beard_combo','premium_upgrade','haircut_frequency','loyalty_invitation','membership_candidate','product_offer','inactive_return','vip_upgrade','birthday','unknown')),
  CONSTRAINT sales_hint_events_moment_chk CHECK (suggested_moment IN ('now','after_booking','post_service','later','never')),
  CONSTRAINT sales_hint_events_score_chk CHECK (score >= 0 AND score <= 100),
  CONSTRAINT sales_hint_events_conf_chk CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT sales_hint_events_thread_len CHECK (thread_id IS NULL OR length(thread_id) <= 128),
  CONSTRAINT sales_hint_events_reason_len CHECK (skipped_reason IS NULL OR length(skipped_reason) <= 64),
  CONSTRAINT sales_hint_events_source_len CHECK (length(source) <= 64)
);

-- 2) Grants (no anon — server/owner reads only)
GRANT SELECT ON public.sales_hint_events TO authenticated;
GRANT ALL ON public.sales_hint_events TO service_role;

-- 3) RLS
ALTER TABLE public.sales_hint_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop owners/staff read own sales hint events"
  ON public.sales_hint_events
  FOR SELECT
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));

-- INSERT/UPDATE/DELETE: no policy → blocked for authenticated; service_role bypasses RLS.

-- 4) Indexes
CREATE INDEX IF NOT EXISTS sales_hint_events_shop_created_idx
  ON public.sales_hint_events (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_shop_type_created_idx
  ON public.sales_hint_events (shop_id, opportunity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_shop_event_created_idx
  ON public.sales_hint_events (shop_id, event_name, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_opportunity_idx
  ON public.sales_hint_events (opportunity_id);

-- 5) Retention
CREATE OR REPLACE FUNCTION public.cleanup_sales_hint_events(retention_days integer DEFAULT 180)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 180));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sales_hint_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

-- 6) Closed-loop helper: conservative status updater (server-side only)
CREATE OR REPLACE FUNCTION public.mark_opportunity_status(
  _opportunity_id uuid,
  _status text,
  _reason text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_updated integer := 0;
BEGIN
  IF _opportunity_id IS NULL THEN RETURN false; END IF;
  IF _status NOT IN ('converted','ignored','expired') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  UPDATE public.sofia_opportunities
     SET status = _status,
         updated_at = now()
   WHERE id = _opportunity_id
     AND status = 'detected';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$function$;

-- Restrict function execution: only service_role can call (defense in depth)
REVOKE ALL ON FUNCTION public.mark_opportunity_status(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_opportunity_status(uuid, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.mark_opportunity_status(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_sales_hint_events(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sales_hint_events(integer) TO service_role;
