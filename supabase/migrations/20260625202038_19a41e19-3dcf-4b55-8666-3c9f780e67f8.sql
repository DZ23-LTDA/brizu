CREATE TABLE IF NOT EXISTS public.error_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL,
  message text NOT NULL,
  stack text,
  context jsonb,
  shop_id uuid,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT ALL ON public.error_logs TO service_role;
GRANT SELECT ON public.error_logs TO authenticated;

ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "error_logs admin read"
  ON public.error_logs
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

CREATE INDEX IF NOT EXISTS idx_error_logs_scope_created ON public.error_logs(scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_shop ON public.error_logs(shop_id, created_at DESC) WHERE shop_id IS NOT NULL;