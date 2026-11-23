CREATE TABLE IF NOT EXISTS public.ai_usage_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID,
  user_id UUID,
  feature TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  fallback_from TEXT,
  fallback_reason TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  estimated_cost NUMERIC(12,6),
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_usage_logs_shop_created_idx ON public.ai_usage_logs (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_feature_created_idx ON public.ai_usage_logs (feature, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_provider_created_idx ON public.ai_usage_logs (provider, created_at DESC);

GRANT SELECT ON public.ai_usage_logs TO authenticated;
GRANT ALL ON public.ai_usage_logs TO service_role;

ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop members can read their shop's AI usage"
ON public.ai_usage_logs FOR SELECT
TO authenticated
USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
