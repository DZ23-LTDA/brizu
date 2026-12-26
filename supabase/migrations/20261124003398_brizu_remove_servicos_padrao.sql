-- R62: remove public.ensure_shop_defaults. Ela criava "Corte" e "Barba" a R$ 0,00 e um "Profissional da casa" em
-- estabelecimento sem serviço ou sem profissional, de qualquer ramo. Nada a chama: nem o app, nem outra função,
-- gatilho, política, visão ou rotina agendada. O serviço e o preço são de quem atende.
-- Nenhum dado muda. Roteiro: item 1.136. Rollback: docs/deploy/rollback/20261124003398-recria-servicos-padrao.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- o corpo de uma função não vira dependência: sem esta conferência, quem a chamasse só falharia no uso
DO $guarda$
DECLARE
  v_quem text;
  v_cron text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_quem
    FROM pg_proc p
   WHERE p.prosrc ILIKE '%ensure_shop_defaults%'
     AND p.oid IS DISTINCT FROM to_regprocedure('public.ensure_shop_defaults(uuid)');
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$SELECT string_agg(coalesce(jobname, jobid::text), ', ') FROM cron.job
                WHERE command ILIKE '%ensure_shop_defaults%'$q$ INTO v_cron;
  END IF;
  IF v_quem IS NOT NULL OR v_cron IS NOT NULL THEN
    RAISE EXCEPTION '3398: ensure_shop_defaults ainda é chamada (funções: %, rotinas: %)',
      coalesce(v_quem, 'nenhuma'), coalesce(v_cron, 'nenhuma');
  END IF;
END $guarda$;

-- sem CASCADE: falha se algo depender dela
DROP FUNCTION IF EXISTS public.ensure_shop_defaults(uuid);

COMMIT;
