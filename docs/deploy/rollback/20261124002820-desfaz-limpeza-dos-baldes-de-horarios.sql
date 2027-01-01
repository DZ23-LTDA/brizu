-- Rollback da 20261124002820 (limpeza dos contadores do limite da consulta de
-- horários): apaga os contadores e tira a rotina agendada e as duas funções.
-- Ordem OBRIGATÓRIA: primeiro volte o app para uma versão SEM o limite; só
-- então rode este SQL. Com o limite no ar e sem a rotina, a tabela cresce sem
-- parar e guarda IPs sem prazo.
BEGIN;

DELETE FROM public.rate_limit_buckets WHERE key LIKE 'horarios:%';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job
     WHERE jobname = 'brizu-limpeza-baldes-de-horarios';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.brizu_agendar_limpeza_baldes_de_horarios();
DROP FUNCTION IF EXISTS public.brizu_limpar_baldes_de_horarios();

COMMIT;
