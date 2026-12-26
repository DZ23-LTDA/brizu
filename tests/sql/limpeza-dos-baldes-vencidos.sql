-- Prova da migração 20261124003322: todo contador de limite vencido sai, e
-- nenhum limite em curso recomeça por causa da limpeza.
--   1. as duas funções são só do servidor;
--   2. rate_limit_check grava o vencimento, e a chave usada com duas janelas vence pela maior;
--   3. ATAQUE: quem estourou o limite e espera a limpeza continua barrado, da
--      janela de 1 minuto à de 32 dias (o teto mensal da IA);
--   4. balde vencido sai seja qual for o prefixo, e com ou sem limpeza o pedido
--      seguinte recebe a mesma resposta;
--   5. balde de antes da migração: fica até 33 dias do último uso e sai depois;
--   6. o bloqueio vem com contagem acima de zero (o app usa zero como marca de contador fora do ar);
--   7. a rotina fica agendada quando há pg_cron, e a antiga, só de horarios:, saiu.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_limpar_baldes_vencidos()',
    'public.brizu_agendar_limpeza_baldes_vencidos()',
    'public.rate_limit_check(text, integer, integer)'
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

-- faz o balde envelhecer: tudo o que ele guarda anda para trás no tempo
CREATE FUNCTION pg_temp.envelhecer(_key text, _quanto interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.rate_limit_buckets
     SET window_start = window_start - _quanto, updated_at = updated_at - _quanto, expira_em = expira_em - _quanto
   WHERE key = _key;
$$;
CREATE FUNCTION pg_temp.existe(_key text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.rate_limit_buckets WHERE key = _key);
$$;

-- 2. vencimento
DO $$
DECLARE v interval;
BEGIN
  PERFORM public.rate_limit_check('prova-3322:duas', 9, 60);
  SELECT expira_em - window_start INTO v FROM public.rate_limit_buckets WHERE key = 'prova-3322:duas';
  IF v IS DISTINCT FROM interval '60 seconds' THEN RAISE EXCEPTION 'vencimento errado: %', v; END IF;
  PERFORM public.rate_limit_check('prova-3322:duas', 9, 3600);
  PERFORM public.rate_limit_check('prova-3322:duas', 9, 60);
  SELECT expira_em - window_start INTO v FROM public.rate_limit_buckets WHERE key = 'prova-3322:duas';
  IF v IS DISTINCT FROM interval '1 hour' THEN RAISE EXCEPTION 'a janela menor encurtou o vencimento: %', v; END IF;
END $$;
-- ATAQUE: a chave de janela longa é chamada com a curta, já vencida: não recomeça nem sai na limpeza
DO $$
DECLARE r record;
BEGIN
  PERFORM public.rate_limit_check('prova-3322:curta', 2, 2764800) FROM generate_series(1, 3);
  PERFORM pg_temp.envelhecer('prova-3322:curta', interval '2 minutes');
  PERFORM public.rate_limit_check('prova-3322:curta', 2, 60);
  PERFORM pg_temp.envelhecer('prova-3322:curta', interval '2 minutes');
  PERFORM public.brizu_limpar_baldes_vencidos();
  SELECT * INTO r FROM public.rate_limit_check('prova-3322:curta', 2, 2764800);
  IF r.allowed OR r.current_count <> 5 THEN RAISE EXCEPTION 'a janela curta zerou a longa: %', r; END IF;
END $$;

-- 3 e 4. cada janela em uso no app
DO $$
DECLARE
  j integer;
  k text;
  r record;
  sem record;
BEGIN
  FOREACH j IN ARRAY ARRAY[60, 300, 600, 1800, 3600, 86400, 2592000, 2764800] LOOP
    k := 'prova-3322:ataque:' || j;
    PERFORM public.rate_limit_check(k, 2, j) FROM generate_series(1, 3);
    -- parado até 5 segundos antes de vencer
    PERFORM pg_temp.envelhecer(k, make_interval(secs => j - 5));
    PERFORM public.brizu_limpar_baldes_vencidos();
    SELECT * INTO r FROM public.rate_limit_check(k, 2, j);
    IF r.allowed OR r.current_count <> 4 THEN
      RAISE EXCEPTION 'a limpeza deu cota nova na janela de % s: allowed=% count=%', j, r.allowed, r.current_count;
    END IF;

    -- 10 segundos depois já venceu: sai, e a resposta é a mesma de quem não foi limpo
    PERFORM pg_temp.envelhecer(k, interval '10 seconds');
    INSERT INTO public.rate_limit_buckets
      SELECT k || ':copia', b.window_start, b.count, b.updated_at, b.expira_em
        FROM public.rate_limit_buckets b WHERE b.key = k;
    SELECT * INTO sem FROM public.rate_limit_check(k || ':copia', 2, j);
    PERFORM public.brizu_limpar_baldes_vencidos();
    IF pg_temp.existe(k) THEN RAISE EXCEPTION 'balde vencido de % s ficou', j; END IF;
    IF NOT pg_temp.existe(k || ':copia') THEN RAISE EXCEPTION 'balde recomeçado de % s saiu', j; END IF;
    SELECT * INTO r FROM public.rate_limit_check(k, 2, j);
    IF r IS DISTINCT FROM sem THEN RAISE EXCEPTION 'janela de % s: com limpeza %, sem limpeza %', j, r, sem; END IF;
  END LOOP;
END $$;

-- 5. baldes de antes da migração
INSERT INTO public.rate_limit_buckets (key, window_start, count, updated_at) VALUES
  ('prova-3322:antigo-32', now() - interval '32 days', 5, now() - interval '32 days'),
  ('prova-3322:antigo-34', now() - interval '34 days', 5, now() - interval '34 days'),
  ('prova-3322:antigo-em-uso', now() - interval '20 days', 5, now() - interval '20 days');
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.rate_limit_check('prova-3322:antigo-em-uso', 5, 2764800);
  IF r.allowed OR r.current_count <> 6 THEN RAISE EXCEPTION 'balde antigo recomeçou ao ganhar vencimento: %', r; END IF;
  PERFORM public.brizu_limpar_baldes_vencidos();
  IF pg_temp.existe('prova-3322:antigo-34') THEN RAISE EXCEPTION 'balde antigo de 34 dias ficou'; END IF;
  IF NOT pg_temp.existe('prova-3322:antigo-32') THEN RAISE EXCEPTION 'balde antigo de 32 dias saiu cedo'; END IF;
  IF (SELECT expira_em - window_start FROM public.rate_limit_buckets WHERE key = 'prova-3322:antigo-em-uso')
     IS DISTINCT FROM interval '2764800 seconds' THEN
    RAISE EXCEPTION 'balde antigo em uso ficou sem vencimento';
  END IF;
END $$;

DO $$
DECLARE r record;
BEGIN
  PERFORM public.rate_limit_check('prova-3322:teto', 1, 300);
  SELECT * INTO r FROM public.rate_limit_check('prova-3322:teto', 1, 300);
  IF r.allowed OR r.current_count < 2 THEN
    RAISE EXCEPTION 'bloqueio sem contagem: allowed=% count=%', r.allowed, r.current_count;
  END IF;
  IF to_regproc('public.brizu_limpar_baldes_de_horarios') IS NOT NULL
     OR to_regproc('public.brizu_agendar_limpeza_baldes_de_horarios') IS NOT NULL THEN
    RAISE EXCEPTION 'a limpeza antiga de horarios: ficou';
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF public.brizu_agendar_limpeza_baldes_vencidos() IS NOT TRUE THEN
      RAISE EXCEPTION 'não agendou';
    END IF;
    IF (SELECT count(*) FROM cron.job
         WHERE jobname = 'brizu-limpeza-baldes-vencidos'
           AND active
           AND schedule = '53 * * * *'
           AND command = 'SELECT public.brizu_limpar_baldes_vencidos();') <> 1 THEN
      RAISE EXCEPTION 'rotina ausente, duplicada ou diferente';
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-limpeza-baldes-de-horarios') THEN
      RAISE EXCEPTION 'a rotina antiga de horarios: ficou agendada';
    END IF;
  END IF;
END $$;

ROLLBACK;
