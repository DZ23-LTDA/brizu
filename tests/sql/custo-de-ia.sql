-- Soma do uso de IA por estabelecimento (migração 20261124003468), no banco EM VIGOR:
--   1) soma por estabelecimento, uso, provedor e modelo, com o mês virando à meia-noite de Brasília;
--   2) o que não tem medida é contado à parte, e a marca de uso perdido não vira chamada;
--   3) pedido barrado pelo limite não conta como uso;
--   4) ATAQUE: dona, super administração, estranho e anon não chamam a soma nem leem as medidas pela API;
--   5) ATAQUE: medida negativa, que baixaria o custo de alguém, é recusada.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE _quem WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text END, true);
  EXECUTE CASE _quem WHEN 'anon' THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLSTATE;
  END;
  RESET ROLE;
  RETURN 'passou';
END $f$;

DO $monta$
DECLARE v_loja uuid; v_outra uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['dona', 'super', 'estranho']) n;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT i.id, 'prova-custo-' || i.id || '@teste.invalid', now() FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone)
  VALUES (ARRAY['salao'], pg_temp.id('dona'), 'Prova Custo', 'prova-custo-' || gen_random_uuid(), 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone)
  VALUES (ARRAY['salao'], pg_temp.id('estranho'), 'Prova Outra', 'prova-custo-' || gen_random_uuid(), 'America/Sao_Paulo')
  RETURNING id INTO v_outra;
  INSERT INTO ids VALUES ('loja', v_loja), ('outra', v_outra);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('dona'), 'owner');
  SET LOCAL session_replication_role = origin;

  INSERT INTO public.ai_usage_logs (shop_id, feature, provider, model, prompt_tokens, cached_tokens, completion_tokens,
                                    audio_segundos, caracteres, status, error_message, created_at) VALUES
    -- fevereiro de 2031: longe de qualquer dado do banco
    (v_loja, 'sofia_whatsapp', 'p', 'm', 100, 40, 10, NULL, NULL, 'ok', NULL, '2031-02-01 00:00:00-03'),
    (v_loja, 'sofia_whatsapp', 'p', 'm', 200, NULL, 20, NULL, NULL, 'ok', NULL, '2031-02-28 23:59:59-03'),
    (v_loja, 'sofia_whatsapp', 'p', 'm', NULL, NULL, NULL, NULL, NULL, 'error', 'AbortError', '2031-02-10 12:00:00-03'),
    (v_loja, 'sofia_whatsapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'error', 'registro_perdido', '2031-02-10 12:00:00-03'),
    (v_loja, 'audio_recebido', 'p', 'a', NULL, NULL, NULL, 12.5, NULL, 'ok', NULL, '2031-02-10 12:00:00-03'),
    (v_loja, 'sofia_chat', NULL, 'rate_limited', 0, NULL, 0, NULL, NULL, 'error', 'limite', '2031-02-10 12:00:00-03'),
    -- um segundo antes e no instante em que o mês acaba, no relógio de Brasília
    (v_loja, 'sofia_whatsapp', 'p', 'm', 999, NULL, 0, NULL, NULL, 'ok', NULL, '2031-01-31 23:59:59-03'),
    (v_loja, 'sofia_whatsapp', 'p', 'm', 999, NULL, 0, NULL, NULL, 'ok', NULL, '2031-03-01 00:00:00-03'),
    -- só a saída veio: falta metade da conta, e isso não pode passar por medida completa
    (v_outra, 'sofia_whatsapp', 'p', 'm', NULL, NULL, 5, NULL, NULL, 'ok', NULL, '2031-02-10 12:00:00-03'),
    (v_outra, 'sofia_whatsapp', 'p', 'm', 7, NULL, 1, NULL, NULL, 'ok', NULL, '2031-02-10 12:00:00-03');
END $monta$;

-- 1) a 3)
SELECT pg_temp.igual('texto do mês',
  (SELECT concat_ws('|', u.chamadas, u.sem_medida, u.perdidos, u.prompt_tokens, u.cached_tokens, u.completion_tokens)
     FROM public.brizu_plataforma_uso_de_ia('2031-02-17') u WHERE u.shop_id = pg_temp.id('loja') AND u.model = 'm'),
  '3|1|0|300|40|30');
SELECT pg_temp.igual('áudio do mês',
  (SELECT concat_ws('|', u.chamadas, u.sem_medida, u.audio_segundos)
     FROM public.brizu_plataforma_uso_de_ia('2031-02-01') u WHERE u.shop_id = pg_temp.id('loja') AND u.model = 'a'),
  '1|0|12.50');
SELECT pg_temp.igual('uso perdido',
  (SELECT concat_ws('|', u.chamadas, u.sem_medida, u.perdidos)
     FROM public.brizu_plataforma_uso_de_ia('2031-02-01') u WHERE u.shop_id = pg_temp.id('loja') AND u.model IS NULL),
  '0|0|1');
SELECT pg_temp.igual('pedido barrado',
  (SELECT count(*) FROM public.brizu_plataforma_uso_de_ia('2031-02-01') u WHERE u.model = 'rate_limited')::text, '0');
SELECT pg_temp.igual('o outro estabelecimento',
  (SELECT concat_ws('|', u.chamadas, u.sem_medida, u.prompt_tokens, u.completion_tokens)
     FROM public.brizu_plataforma_uso_de_ia('2031-02-01') u WHERE u.shop_id = pg_temp.id('outra')),
  '2|1|7|6');

-- 5)
DO $negativa$
BEGIN
  INSERT INTO public.ai_usage_logs (shop_id, feature, status, audio_segundos)
  VALUES (pg_temp.id('loja'), 'audio_recebido', 'ok', -60);
  RAISE EXCEPTION 'FALHOU: medida negativa entrou';
EXCEPTION WHEN check_violation THEN NULL;
END $negativa$;

-- 4)
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.igual(q || ': somar', pg_temp.como(q, 'SELECT * FROM public.brizu_plataforma_uso_de_ia(''2031-02-01'')'), '42501'),
       pg_temp.igual(q || ': ler as medidas', pg_temp.como(q, 'SELECT audio_segundos FROM public.ai_usage_logs'), '42501')
  FROM unnest(ARRAY['dona', 'super', 'estranho', 'anon']) q;
RESET SESSION AUTHORIZATION;

SELECT 'OK: custo de IA por estabelecimento' AS resultado;
ROLLBACK;
