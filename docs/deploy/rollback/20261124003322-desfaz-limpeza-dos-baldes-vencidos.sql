-- Rollback da 20261124003322 (limpeza de todo contador de limite vencido): tira a
-- rotina agendada, as duas funções e a coluna, devolve rate_limit_check ao texto
-- do schema inicial e a limpeza de horarios: (funções e rotina da 20261124002820). Os limites em curso continuam valendo.
-- REABRE a falha: os contadores com IP das outras rotas voltam a ficar guardados sem prazo.
-- O app não usa a coluna nem as funções: a ordem com o app não importa.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job
     WHERE jobname = 'brizu-limpeza-baldes-vencidos';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.brizu_agendar_limpeza_baldes_vencidos();
DROP FUNCTION IF EXISTS public.brizu_limpar_baldes_vencidos();

CREATE OR REPLACE FUNCTION public.rate_limit_check(_key text, _limit integer, _window_seconds integer) RETURNS TABLE(allowed boolean, current_count integer, retry_after integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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

ALTER TABLE public.rate_limit_buckets DROP COLUMN IF EXISTS expira_em;

-- como na 20261124002820
CREATE OR REPLACE FUNCTION public.brizu_limpar_baldes_de_horarios()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _baldes integer;
BEGIN
  DELETE FROM public.rate_limit_buckets
   WHERE key LIKE 'horarios:%'
     AND updated_at < now() - interval '1 hour';
  GET DIAGNOSTICS _baldes = ROW_COUNT;
  RETURN _baldes;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_limpar_baldes_de_horarios() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_limpar_baldes_de_horarios() TO service_role;

-- Rotina de hora em hora (só SQL, sem segredo). Sem pg_cron, só avisa (passo do
-- checklist de deploy: supabase/verificacoes/deploy-rotinas-agendadas.sql).
CREATE OR REPLACE FUNCTION public.brizu_agendar_limpeza_baldes_de_horarios()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_limpeza_baldes_de_horarios: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-limpeza-baldes-de-horarios') THEN
    PERFORM cron.unschedule('brizu-limpeza-baldes-de-horarios');
  END IF;

  PERFORM cron.schedule(
    'brizu-limpeza-baldes-de-horarios',
    '23 * * * *',
    'SELECT public.brizu_limpar_baldes_de_horarios();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_limpeza_baldes_de_horarios()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_limpeza_baldes_de_horarios() TO service_role;

DO $agenda$
BEGIN
  IF public.brizu_agendar_limpeza_baldes_de_horarios() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-limpeza-baldes-de-horarios não ficou agendada';
  END IF;
END $agenda$;

COMMIT;
