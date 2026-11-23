
CREATE TABLE public.sofia_action_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  thread_id text NULL,
  action_type text NOT NULL,
  priority text NOT NULL,
  confidence numeric NOT NULL,
  relationship_score numeric NULL,
  churn_risk text NULL,
  urgency text NULL,
  recommendation_reason text NULL,
  suggested_timing text NULL,
  expires_at timestamptz NULL,
  requires_human boolean NOT NULL DEFAULT false,
  should_recommend boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'recommended',
  source text NOT NULL DEFAULT 'sofia_relationship_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_action_recommendations_action_type_chk CHECK (action_type IN (
    'recommend_return_contact',
    'recommend_manual_followup',
    'recommend_loyalty_invite',
    'recommend_vip_attention',
    'recommend_feedback_request',
    'recommend_membership_review',
    'recommend_no_action'
  )),
  CONSTRAINT sofia_action_recommendations_priority_chk CHECK (priority IN ('low','medium','high','critical')),
  CONSTRAINT sofia_action_recommendations_status_chk CHECK (status IN ('recommended','dismissed','completed','expired')),
  CONSTRAINT sofia_action_recommendations_confidence_chk CHECK (confidence >= 0 AND confidence <= 100)
);

GRANT SELECT ON public.sofia_action_recommendations TO authenticated;
GRANT ALL ON public.sofia_action_recommendations TO service_role;

ALTER TABLE public.sofia_action_recommendations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sofia_action_recommendations_select_shop_members"
  ON public.sofia_action_recommendations
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  );

CREATE INDEX idx_sofia_action_recommendations_shop_created
  ON public.sofia_action_recommendations (shop_id, created_at DESC);

CREATE INDEX idx_sofia_action_recommendations_shop_action_recent
  ON public.sofia_action_recommendations (shop_id, action_type, created_at DESC);

CREATE INDEX idx_sofia_action_recommendations_customer
  ON public.sofia_action_recommendations (shop_id, customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;

CREATE TRIGGER trg_sofia_action_recommendations_updated_at
  BEFORE UPDATE ON public.sofia_action_recommendations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.cleanup_sofia_action_recommendations(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 365));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_action_recommendations
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
