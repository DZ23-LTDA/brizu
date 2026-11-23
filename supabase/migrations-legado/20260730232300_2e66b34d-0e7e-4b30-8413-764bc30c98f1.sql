CREATE TABLE IF NOT EXISTS public.sofia_return_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  predicted_return_date date NOT NULL,
  return_window_start date NULL,
  return_window_end date NULL,
  prediction_confidence numeric NOT NULL,
  recurrence_pattern text NULL,
  urgency text NULL,
  overdue boolean NULL,
  recommendation text NULL,
  source text NOT NULL DEFAULT 'relationship_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srp_conf_chk CHECK (prediction_confidence >= 0 AND prediction_confidence <= 100),
  CONSTRAINT srp_urgency_chk CHECK (urgency IS NULL OR urgency IN ('none','low','medium','high','critical')),
  CONSTRAINT srp_recurrence_chk CHECK (recurrence_pattern IS NULL OR recurrence_pattern IN ('frequent','regular','occasional','sporadic','unknown')),
  CONSTRAINT srp_recommendation_chk CHECK (recommendation IS NULL OR recommendation IN ('no_action','monitor','gentle_nudge','reengage','recover','critical_recovery')),
  CONSTRAINT srp_source_len CHECK (length(source) <= 64),
  CONSTRAINT srp_window_chk CHECK (
    return_window_start IS NULL OR return_window_end IS NULL OR return_window_start <= return_window_end
  )
);

GRANT SELECT ON public.sofia_return_predictions TO authenticated;
GRANT ALL ON public.sofia_return_predictions TO service_role;

ALTER TABLE public.sofia_return_predictions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners/staff read own return predictions" ON public.sofia_return_predictions;
CREATE POLICY "Shop owners/staff read own return predictions"
  ON public.sofia_return_predictions
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX IF NOT EXISTS srp_shop_created_idx
  ON public.sofia_return_predictions (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS srp_shop_customer_created_idx
  ON public.sofia_return_predictions (shop_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS srp_shop_urgency_idx
  ON public.sofia_return_predictions (shop_id, urgency);
CREATE INDEX IF NOT EXISTS srp_predicted_date_idx
  ON public.sofia_return_predictions (predicted_return_date);

CREATE OR REPLACE FUNCTION public.cleanup_sofia_return_predictions(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 365));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_return_predictions
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_return_predictions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_return_predictions(integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_return_drift_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  window_days integer NOT NULL DEFAULT 90,
  prediction_count integer NOT NULL DEFAULT 0,
  prediction_accuracy numeric NULL,
  average_error_days numeric NULL,
  median_error_days numeric NULL,
  predictions_inside_window integer NOT NULL DEFAULT 0,
  predictions_outside_window integer NOT NULL DEFAULT 0,
  drift_score numeric NULL,
  confidence_accuracy numeric NULL,
  overdue_count integer NOT NULL DEFAULT 0,
  by_urgency jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'computed',
  computed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srds_window_chk CHECK (window_days BETWEEN 7 AND 365),
  CONSTRAINT srds_status_chk CHECK (status IN ('computed','partial','failed')),
  CONSTRAINT srds_accuracy_chk CHECK (prediction_accuracy IS NULL OR (prediction_accuracy >= 0 AND prediction_accuracy <= 100)),
  CONSTRAINT srds_drift_chk CHECK (drift_score IS NULL OR (drift_score >= 0 AND drift_score <= 100)),
  CONSTRAINT srds_conf_chk CHECK (confidence_accuracy IS NULL OR (confidence_accuracy >= 0 AND confidence_accuracy <= 100))
);

GRANT SELECT ON public.sofia_return_drift_snapshots TO authenticated;
GRANT ALL ON public.sofia_return_drift_snapshots TO service_role;

CREATE INDEX IF NOT EXISTS srds_shop_computed_idx ON public.sofia_return_drift_snapshots (shop_id, computed_at DESC);
CREATE INDEX IF NOT EXISTS srds_computed_idx ON public.sofia_return_drift_snapshots (computed_at DESC);

ALTER TABLE public.sofia_return_drift_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "drift snapshots shop members read" ON public.sofia_return_drift_snapshots;
CREATE POLICY "drift snapshots shop members read"
  ON public.sofia_return_drift_snapshots
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  );

CREATE OR REPLACE FUNCTION public.cleanup_sofia_return_drift_snapshots(_retain_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM public.sofia_return_drift_snapshots
   WHERE computed_at < now() - make_interval(days => _retain_days);
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_return_drift_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_return_drift_snapshots(integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_action_recommendations (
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
    'recommend_return_contact','recommend_manual_followup','recommend_loyalty_invite',
    'recommend_vip_attention','recommend_feedback_request','recommend_membership_review',
    'recommend_no_action'
  )),
  CONSTRAINT sofia_action_recommendations_priority_chk CHECK (priority IN ('low','medium','high','critical')),
  CONSTRAINT sofia_action_recommendations_status_chk CHECK (status IN ('recommended','dismissed','completed','expired')),
  CONSTRAINT sofia_action_recommendations_confidence_chk CHECK (confidence >= 0 AND confidence <= 100),
  CONSTRAINT sofia_action_recommendations_churn_risk_chk CHECK (
    churn_risk IS NULL OR churn_risk IN ('low','medium','high','critical','unknown')
  ),
  CONSTRAINT sofia_action_recommendations_urgency_chk CHECK (
    urgency IS NULL OR urgency IN ('none','low','medium','high','critical')
  ),
  CONSTRAINT sofia_action_recommendations_timing_chk CHECK (
    suggested_timing IS NULL OR suggested_timing IN ('now','today','this_week','later','never')
  )
);

GRANT SELECT ON public.sofia_action_recommendations TO authenticated;
GRANT ALL ON public.sofia_action_recommendations TO service_role;

ALTER TABLE public.sofia_action_recommendations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sar_select_shop ON public.sofia_action_recommendations;
CREATE POLICY sar_select_shop
  ON public.sofia_action_recommendations
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

DROP POLICY IF EXISTS sar_service_role_all ON public.sofia_action_recommendations;
CREATE POLICY sar_service_role_all
  ON public.sofia_action_recommendations
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE INDEX IF NOT EXISTS sofia_action_recommendations_shop_created_idx
  ON public.sofia_action_recommendations (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_action_recommendations_customer_idx
  ON public.sofia_action_recommendations (customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sofia_action_recommendations_status_idx
  ON public.sofia_action_recommendations (shop_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_sofia_action_recommendations_updated_at ON public.sofia_action_recommendations;
CREATE TRIGGER trg_sofia_action_recommendations_updated_at
  BEFORE UPDATE ON public.sofia_action_recommendations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.cleanup_sofia_action_recommendations(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  IF retention_days IS NULL OR retention_days < 30 THEN
    retention_days := 30;
  END IF;

  WITH del AS (
    DELETE FROM public.sofia_action_recommendations
    WHERE created_at < now() - make_interval(days => retention_days)
    RETURNING 1
  )
  SELECT count(*) INTO deleted_count FROM del;

  RETURN COALESCE(deleted_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_action_recommendations(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_action_recommendations(integer) TO service_role;

ALTER TABLE public.sofia_action_recommendations
  ADD COLUMN IF NOT EXISTS reviewed_by uuid NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reviewed_reason_code text NULL,
  ADD COLUMN IF NOT EXISTS reviewed_source text NULL;

ALTER TABLE public.sofia_action_recommendations
  DROP CONSTRAINT IF EXISTS sofia_action_recommendations_reason_code_chk;
ALTER TABLE public.sofia_action_recommendations
  ADD CONSTRAINT sofia_action_recommendations_reason_code_chk CHECK (
    reviewed_reason_code IS NULL OR reviewed_reason_code IN (
      'completed_action_taken','completed_customer_contacted',
      'dismissed_not_relevant','dismissed_already_handled','dismissed_low_priority',
      'dismissed_other','expired_window_passed','expired_no_action'
    )
  );

ALTER TABLE public.sofia_action_recommendations
  DROP CONSTRAINT IF EXISTS sofia_action_recommendations_reviewed_source_chk;
ALTER TABLE public.sofia_action_recommendations
  ADD CONSTRAINT sofia_action_recommendations_reviewed_source_chk CHECK (
    reviewed_source IS NULL OR reviewed_source IN ('dashboard','api','cron','system')
  );

CREATE INDEX IF NOT EXISTS sofia_action_recommendations_reviewed_at_idx
  ON public.sofia_action_recommendations (shop_id, reviewed_at DESC)
  WHERE reviewed_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sofia_action_review_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recommendation_id uuid NOT NULL REFERENCES public.sofia_action_recommendations(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL,
  previous_status text NOT NULL,
  new_status text NOT NULL,
  reviewed_by uuid NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  review_source text NOT NULL DEFAULT 'dashboard',
  reason_code text NULL,
  duration_since_recommended_ms bigint NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_action_review_log_prev_status_chk CHECK (
    previous_status IN ('recommended','dismissed','completed','expired')
  ),
  CONSTRAINT sofia_action_review_log_new_status_chk CHECK (
    new_status IN ('recommended','dismissed','completed','expired')
  ),
  CONSTRAINT sofia_action_review_log_source_chk CHECK (
    review_source IN ('dashboard','api','cron','system')
  ),
  CONSTRAINT sofia_action_review_log_reason_chk CHECK (
    reason_code IS NULL OR reason_code IN (
      'completed_action_taken','completed_customer_contacted',
      'dismissed_not_relevant','dismissed_already_handled','dismissed_low_priority',
      'dismissed_other','expired_window_passed','expired_no_action'
    )
  )
);

GRANT SELECT ON public.sofia_action_review_log TO authenticated;
GRANT ALL ON public.sofia_action_review_log TO service_role;

CREATE INDEX IF NOT EXISTS sofia_action_review_log_recommendation_idx
  ON public.sofia_action_review_log (recommendation_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS sofia_action_review_log_shop_idx
  ON public.sofia_action_review_log (shop_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS sofia_action_review_log_reviewer_idx
  ON public.sofia_action_review_log (reviewed_by, reviewed_at DESC)
  WHERE reviewed_by IS NOT NULL;

ALTER TABLE public.sofia_action_review_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sarl_select_shop ON public.sofia_action_review_log;
CREATE POLICY sarl_select_shop
  ON public.sofia_action_review_log
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

DROP POLICY IF EXISTS sarl_service_role_all ON public.sofia_action_review_log;
CREATE POLICY sarl_service_role_all
  ON public.sofia_action_review_log
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.sofia_manager_snapshots (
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

CREATE INDEX IF NOT EXISTS idx_sofia_manager_snapshots_shop_created
  ON public.sofia_manager_snapshots (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sofia_manager_snapshots_created
  ON public.sofia_manager_snapshots (created_at DESC);

GRANT SELECT ON public.sofia_manager_snapshots TO authenticated;
GRANT ALL ON public.sofia_manager_snapshots TO service_role;

ALTER TABLE public.sofia_manager_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sms_select_shop_members" ON public.sofia_manager_snapshots;
CREATE POLICY "sms_select_shop_members"
  ON public.sofia_manager_snapshots
  FOR SELECT
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "sms_select_super_admin" ON public.sofia_manager_snapshots;
CREATE POLICY "sms_select_super_admin"
  ON public.sofia_manager_snapshots
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));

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

REVOKE ALL ON FUNCTION public.cleanup_sofia_manager_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_manager_snapshots(integer) TO service_role;

DROP TABLE IF EXISTS public.claim_invites CASCADE;
DROP TABLE IF EXISTS public.barbershop_images CASCADE;
DROP TABLE IF EXISTS public.barbershop_hours CASCADE;
DROP TABLE IF EXISTS public.barbershop_services CASCADE;
DROP TABLE IF EXISTS public.barbershops CASCADE;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS source_platform   TEXT,
  ADD COLUMN IF NOT EXISTS source_url        TEXT,
  ADD COLUMN IF NOT EXISTS claim_status      TEXT NOT NULL DEFAULT 'claimed',
  ADD COLUMN IF NOT EXISTS claimed_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS has_real_photos   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS photo_status      TEXT NOT NULL DEFAULT 'missing',
  ADD COLUMN IF NOT EXISTS primary_image_type TEXT NOT NULL DEFAULT 'default';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_claim_status_check') THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_claim_status_check
      CHECK (claim_status IN ('imported','invited','claimed','hidden','removed'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_photo_status_check') THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_photo_status_check
      CHECK (photo_status IN ('missing','imported','pending_permission','approved'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_primary_image_type_check') THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_primary_image_type_check
      CHECK (primary_image_type IN ('default','imported','uploaded'));
  END IF;
END$$;

CREATE UNIQUE INDEX IF NOT EXISTS shops_source_url_uniq
  ON public.shops (source_url) WHERE source_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shops_claim_status ON public.shops (claim_status);
CREATE INDEX IF NOT EXISTS idx_shops_source_platform ON public.shops (source_platform);

CREATE TABLE IF NOT EXISTS public.shop_claim_invites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('active','used','expired','revoked')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  used_by     UUID,
  created_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_claim_invites TO authenticated;
GRANT ALL ON public.shop_claim_invites TO service_role;

ALTER TABLE public.shop_claim_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shop_claim_invites_admin_all" ON public.shop_claim_invites;
CREATE POLICY "shop_claim_invites_admin_all"
  ON public.shop_claim_invites
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));

CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_shop_status
  ON public.shop_claim_invites (shop_id, status);
CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_token_hash
  ON public.shop_claim_invites (token_hash);
CREATE INDEX IF NOT EXISTS idx_shop_claim_invites_expires_at
  ON public.shop_claim_invites (expires_at);

DROP TRIGGER IF EXISTS trg_shop_claim_invites_updated_at ON public.shop_claim_invites;
CREATE TRIGGER trg_shop_claim_invites_updated_at
  BEFORE UPDATE ON public.shop_claim_invites
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.redeem_shop_claim_invite(
  _token_hash TEXT,
  _user_id    UUID
) RETURNS TABLE(ok BOOLEAN, shop_id UUID, error TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.shop_claim_invites%ROWTYPE;
BEGIN
  SELECT * INTO v_inv
    FROM public.shop_claim_invites
   WHERE token_hash = _token_hash
   FOR UPDATE;

  IF v_inv.id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN;
  END IF;
  IF v_inv.status <> 'active' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN;
  END IF;
  IF v_inv.expires_at < now() THEN
    UPDATE public.shop_claim_invites SET status='expired' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  UPDATE public.shops
     SET owner_id    = _user_id,
         claim_status = 'claimed',
         claimed_at   = now(),
         updated_at   = now()
   WHERE id = v_inv.shop_id;

  INSERT INTO public.shop_members(shop_id, user_id, role)
    VALUES (v_inv.shop_id, _user_id, 'owner')
    ON CONFLICT DO NOTHING;

  UPDATE public.shop_claim_invites
     SET status='used', used_at=now(), used_by=_user_id
   WHERE id = v_inv.id;

  RETURN QUERY SELECT true, v_inv.shop_id, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_shop_claim_invite(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_shop_claim_invite(TEXT, UUID) TO service_role;