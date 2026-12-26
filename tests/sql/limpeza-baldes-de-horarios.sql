-- Prova da migração 20261124002820: limpeza dos contadores do limite da
-- consulta pública de horários.
--   1. as duas funções são só do servidor;
--   2. a limpeza apaga o balde 'horarios:' parado há mais de 1 hora e deixa o
--      recente e os baldes de outras rotas;
--   3. o bloqueio de rate_limit_check vem com contagem acima de zero (o app usa
--      contagem zero como marca de contador fora do ar);
--   4. a rotina fica agendada quando há pg_cron.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_limpar_baldes_de_horarios()',
    'public.brizu_agendar_limpeza_baldes_de_horarios()'
  ] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE')
       OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('public', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'função % executável fora do servidor', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role sem EXECUTE em %', f;
    END IF;
  END LOOP;
END $$;

-- um balde criado pelo caminho real do app (rate_limit_check grava a chave como
-- recebeu) e depois envelhecido
SELECT public.rate_limit_check('horarios:loja:prova-real', 600, 300);
UPDATE public.rate_limit_buckets
   SET window_start = now() - interval '2 hours', updated_at = now() - interval '2 hours'
 WHERE key = 'horarios:loja:prova-real';

INSERT INTO public.rate_limit_buckets (key, window_start, count, updated_at) VALUES
  ('horarios:prova-velho', now() - interval '2 hours', 3, now() - interval '2 hours'),
  ('horarios:loja:prova-velho', now() - interval '61 minutes', 3, now() - interval '61 minutes'),
  ('horarios:prova-recente', now() - interval '10 minutes', 3, now() - interval '10 minutes'),
  ('public_booking:prova-velho', now() - interval '2 hours', 3, now() - interval '2 hours');

DO $$
DECLARE restantes text[];
BEGIN
  IF public.brizu_limpar_baldes_de_horarios() < 3 THEN
    RAISE EXCEPTION 'a limpeza não apagou os três baldes velhos';
  END IF;
  SELECT array_agg(key ORDER BY key) INTO restantes
    FROM public.rate_limit_buckets
   WHERE key LIKE '%prova-%';
  IF restantes IS DISTINCT FROM ARRAY['horarios:prova-recente', 'public_booking:prova-velho'] THEN
    RAISE EXCEPTION 'baldes restantes errados: %', restantes;
  END IF;
END $$;

DO $$
DECLARE r record;
BEGIN
  PERFORM public.rate_limit_check('horarios:prova-teto', 1, 300);
  SELECT * INTO r FROM public.rate_limit_check('horarios:prova-teto', 1, 300);
  IF r.allowed OR r.current_count < 2 THEN
    RAISE EXCEPTION 'bloqueio sem contagem: allowed=% count=%', r.allowed, r.current_count;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF public.brizu_agendar_limpeza_baldes_de_horarios() IS NOT TRUE THEN
      RAISE EXCEPTION 'não agendou';
    END IF;
    IF (SELECT count(*) FROM cron.job
         WHERE jobname = 'brizu-limpeza-baldes-de-horarios'
           AND active
           AND schedule = '23 * * * *'
           AND command = 'SELECT public.brizu_limpar_baldes_de_horarios();') <> 1 THEN
      RAISE EXCEPTION 'rotina ausente, duplicada ou diferente';
    END IF;
  END IF;
END $$;

ROLLBACK;
