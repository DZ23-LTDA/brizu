
-- PR-042: Sofia Manager — Snapshot Persistence & Historical Timeline
-- Append-only operational snapshots. No PII. service_role writes only.

CREATE TABLE public.sofia_manager_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  overall_score numeric NOT NULL,
  overall_status text NOT NULL,
  relationship_score numeric,
  sales_score numeric,
  concierge_score numeric,
  ai_score numeric,
  booking_score numeric,
  conversation_score numeric,
  cache_score numeric,
  alerts_count integer,
  pending_reviews integer,
  recommendations_pending integer,
  manager_version text,
  generated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_overall_score_range CHECK (overall_score >= 0 AND overall_score <= 100),
  CONSTRAINT sms_relationship_score_range CHECK (relationship_score IS NULL OR (relationship_score >= 0 AND relationship_score <= 100)),
  CONSTRAINT sms_sales_score_range CHECK (sales_score IS NULL OR (sales_score >= 0 AND sales_score <= 100)),
  CONSTRAINT sms_concierge_score_range CHECK (concierge_score IS NULL OR (concierge_score >= 0 AND concierge_score <= 100)),
  CONSTRAINT sms_ai_score_range CHECK (ai_score IS NULL OR (ai_score >= 0 AND ai_score <= 100)),
  CONSTRAINT sms_booking_score_range CHECK (booking_score IS NULL OR (booking_score >= 0 AND booking_score <= 100)),
  CONSTRAINT sms_conversation_score_range CHECK (conversation_score IS NULL OR (conversation_score >= 0 AND conversation_score <= 100)),
  CONSTRAINT sms_cache_score_range CHECK (cache_score IS NULL OR (cache_score >= 0 AND cache_score <= 100)),
  CONSTRAINT sms_status_enum CHECK (overall_status IN ('excellent','healthy','attention','warning','critical')),
  CONSTRAINT sms_manager_version_len CHECK (manager_version IS NULL OR length(manager_version) <= 32)
);

CREATE INDEX idx_sofia_manager_snapshots_shop_created
  ON public.sofia_manager_snapshots (shop_id, created_at DESC);
CREATE INDEX idx_sofia_manager_snapshots_created
  ON public.sofia_manager_snapshots (created_at DESC);

GRANT SELECT ON public.sofia_manager_snapshots TO authenticated;
GRANT ALL ON public.sofia_manager_snapshots TO service_role;

ALTER TABLE public.sofia_manager_snapshots ENABLE ROW LEVEL SECURITY;

-- SELECT: shop owner/staff for own shop; super_admin global
CREATE POLICY "sms_select_shop_members"
  ON public.sofia_manager_snapshots
  FOR SELECT
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "sms_select_super_admin"
  ON public.sofia_manager_snapshots
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));

-- Writes restricted to service_role only (no INSERT/UPDATE/DELETE policy for authenticated).

-- Retention helper (append-only cleanup)
CREATE OR REPLACE FUNCTION public.cleanup_sofia_manager_snapshots(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 365));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_manager_snapshots
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
