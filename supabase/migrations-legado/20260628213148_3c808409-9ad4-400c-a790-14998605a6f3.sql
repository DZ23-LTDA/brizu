
CREATE TABLE public.sofia_return_drift_snapshots (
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

CREATE INDEX srds_shop_computed_idx ON public.sofia_return_drift_snapshots (shop_id, computed_at DESC);
CREATE INDEX srds_computed_idx ON public.sofia_return_drift_snapshots (computed_at DESC);

ALTER TABLE public.sofia_return_drift_snapshots ENABLE ROW LEVEL SECURITY;

CREATE POLICY "drift snapshots shop members read"
  ON public.sofia_return_drift_snapshots
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  );

-- Inserts/updates/deletes are restricted to service_role (no policy = denied for authenticated).

-- Retention cleanup: keep 365 days of snapshots.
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
