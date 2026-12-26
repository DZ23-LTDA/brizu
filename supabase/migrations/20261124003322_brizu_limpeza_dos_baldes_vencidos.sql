-- R64: todo contador de limite vencido sai da tabela, qualquer que seja a rota.
--
-- rate_limit_buckets guarda um balde por chave, e muitas chaves levam o IP de
-- quem pediu. Só três prefixos eram limpos (horarios:, indicacao-salao: e
-- remocao-catalogo:); os outros ficavam para sempre: dado pessoal sem prazo
-- (LGPD art. 6º, III, e art. 16) e uma tabela que só cresce.
--
-- Não há um prazo único que sirva: as janelas vão de 60 segundos a 32 dias (o
-- teto mensal da IA). Um prazo curto zeraria o teto do mês de quem ficasse
-- parado; um longo guardaria por um mês o IP de um limite de 5 minutos. Por
-- isso cada balde passa a dizer quando vence (expira_em = início + janela), e a
-- limpeza apaga só o que rate_limit_check já recomeçaria do zero no pedido
-- seguinte. Apagar um balde vencido não dá cota a ninguém.
--
-- Balde anterior a esta migração não diz quando vence: sai 33 dias depois do
-- último uso, mais que a maior janela. Se for usado antes, ganha o vencimento.
--
-- A limpeza só de horarios: (20261124002820) fica sem função e sai: a rotina
-- agendada e as duas funções. Nada no app as chamava.
--
-- Rollback: docs/deploy/rollback/20261124003322-desfaz-limpeza-dos-baldes-vencidos.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.rate_limit_buckets ADD COLUMN expira_em timestamptz;
COMMENT ON COLUMN public.rate_limit_buckets.expira_em IS
  'Fim da janela em curso. Depois disso o balde não limita mais nada e a limpeza o apaga. Vazio: criado antes da 20261124003322.';

-- Igual à do schema inicial, mais o vencimento. Uma diferença: a mesma chave usada
-- com janelas diferentes só recomeça depois de vencer a maior (antes, a janela
-- menor zerava a contagem da maior). Nenhuma rota faz isso hoje.
CREATE OR REPLACE FUNCTION public.rate_limit_check(_key text, _limit integer, _window_seconds integer)
RETURNS TABLE(allowed boolean, current_count integer, retry_after integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_janela INTERVAL := make_interval(secs => _window_seconds);
  v_row public.rate_limit_buckets%ROWTYPE;
BEGIN
  INSERT INTO public.rate_limit_buckets AS b (key, window_start, count, updated_at, expira_em)
    VALUES (_key, v_now, 1, v_now, v_now + v_janela)
  ON CONFLICT (key) DO UPDATE
    SET (count, window_start, expira_em) = (
          SELECT CASE WHEN f.fim < v_now THEN 1 ELSE b.count + 1 END,
                 CASE WHEN f.fim < v_now THEN v_now ELSE b.window_start END,
                 CASE WHEN f.fim < v_now THEN v_now + v_janela ELSE f.fim END
            -- GREATEST ignora o vencimento vazio dos contadores antigos
            FROM (SELECT GREATEST(b.expira_em, b.window_start + v_janela)) AS f(fim)),
        updated_at = v_now
    RETURNING * INTO v_row;

  allowed := v_row.count <= _limit;
  current_count := v_row.count;
  retry_after := GREATEST(0, EXTRACT(EPOCH FROM (v_row.expira_em - v_now))::INTEGER);
  RETURN NEXT;
END;
$fn$;

CREATE FUNCTION public.brizu_limpar_baldes_vencidos()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _baldes integer;
BEGIN
  DELETE FROM public.rate_limit_buckets
   WHERE expira_em < now()
      OR (expira_em IS NULL AND updated_at < now() - interval '33 days');
  GET DIAGNOSTICS _baldes = ROW_COUNT;
  RETURN _baldes;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_limpar_baldes_vencidos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_limpar_baldes_vencidos() TO service_role;

-- Rotina de hora em hora (só SQL, sem segredo). Sem pg_cron, só avisa (passo do
-- checklist de deploy: supabase/verificacoes/deploy-rotinas-agendadas.sql).
CREATE FUNCTION public.brizu_agendar_limpeza_baldes_vencidos()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_limpeza_baldes_vencidos: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-limpeza-baldes-vencidos') THEN
    PERFORM cron.unschedule('brizu-limpeza-baldes-vencidos');
  END IF;

  PERFORM cron.schedule(
    'brizu-limpeza-baldes-vencidos',
    '53 * * * *',
    'SELECT public.brizu_limpar_baldes_vencidos();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_limpeza_baldes_vencidos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_limpeza_baldes_vencidos() TO service_role;

DO $agenda$
BEGIN
  IF public.brizu_agendar_limpeza_baldes_vencidos() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-limpeza-baldes-vencidos não ficou agendada';
  END IF;
END $agenda$;

DO $antiga$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job
     WHERE jobname = 'brizu-limpeza-baldes-de-horarios';
  END IF;
END $antiga$;
DROP FUNCTION public.brizu_agendar_limpeza_baldes_de_horarios();
DROP FUNCTION public.brizu_limpar_baldes_de_horarios();

COMMIT;
