CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT ALL ON public.rate_limit_buckets TO service_role;
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
-- no policies: only service_role accesses this table

CREATE OR REPLACE FUNCTION public.rate_limit_check(
  _key TEXT,
  _limit INTEGER,
  _window_seconds INTEGER
) RETURNS TABLE (allowed BOOLEAN, current_count INTEGER, retry_after INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_row public.rate_limit_buckets%ROWTYPE;
  v_new_count INTEGER;
  v_new_start TIMESTAMPTZ;
BEGIN
  INSERT INTO public.rate_limit_buckets(key, window_start, count, updated_at)
    VALUES (_key, v_now, 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
        WHEN public.rate_limit_buckets.window_start < v_now - make_interval(secs => _window_seconds) THEN 1
        ELSE public.rate_limit_buckets.count + 1
      END,
      window_start = CASE
        WHEN public.rate_limit_buckets.window_start < v_now - make_interval(secs => _window_seconds) THEN v_now
        ELSE public.rate_limit_buckets.window_start
      END,
      updated_at = v_now
    RETURNING * INTO v_row;

  v_new_count := v_row.count;
  v_new_start := v_row.window_start;

  allowed := v_new_count <= _limit;
  current_count := v_new_count;
  retry_after := GREATEST(
    0,
    _window_seconds - EXTRACT(EPOCH FROM (v_now - v_new_start))::INTEGER
  );
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_check(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_check(TEXT, INTEGER, INTEGER) TO service_role;