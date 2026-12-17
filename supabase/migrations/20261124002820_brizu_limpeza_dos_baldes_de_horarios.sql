-- G6 item 9: limpeza dos contadores do limite da consulta pública de horários.
--
-- A consulta não pede login e passou a contar pedidos por IP (e por IP + loja)
-- em rate_limit_buckets, com chaves de prefixo 'horarios:'. Cada IP novo cria
-- linhas que rate_limit_check só reaproveita, nunca apaga: sem esta rotina a
-- tabela cresce sem parar, e guardaria IPs sem necessidade (LGPD art. 6º, III).
--
-- A janela do limite é de 5 minutos: um balde parado há mais de 1 hora não
-- conta para mais nada. Só o prefixo desta rota é apagado.
--
-- Rollback (só depois de voltar o app para uma versão sem o limite):
--   docs/deploy/rollback/20261124002820-desfaz-limpeza-dos-baldes-de-horarios.sql

BEGIN;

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
