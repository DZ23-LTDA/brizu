CREATE INDEX IF NOT EXISTS idx_error_logs_created
  ON public.error_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_scope_created
  ON public.error_logs (scope, created_at DESC);