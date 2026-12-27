-- PLANO-BRIZU R64 (migração 20261124003327): na troca de dona, a cobrança de quem saiu entra na fila de encerramento.
-- Roda numa transação e DESFAZ tudo. A Stripe não é chamada: aqui se prova a fila; o encerramento é dos unitários.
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
CREATE FUNCTION pg_temp.igual(_o_que text, _veio anyelement, _certo anyelement) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- a troca como o servidor faz: service_role, só grava owner_id
CREATE OR REPLACE FUNCTION pg_temp.trocar(_loja text, _nova text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  UPDATE public.shops SET owner_id = pg_temp.id(_nova) WHERE id = pg_temp.id(_loja);
  RESET ROLE;
END $f$;
-- a fila da loja: referência, de quem é e situação
CREATE FUNCTION pg_temp.fila(_loja text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(c.referencia || ':' || i.nome || ':' || c.situacao, ' ' ORDER BY c.referencia), '')
    FROM private.brizu_cobranca_a_encerrar c JOIN ids i ON i.id = c.anterior WHERE c.shop_id = pg_temp.id(_loja)
$f$;
CREATE FUNCTION pg_temp.assinar(_ref text, _quem text, _loja text, _status text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.stripe_subscriptions
    (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
  VALUES (pg_temp.id(_quem), pg_temp.id(_loja), _ref, 'cus_prova_' || _quem, 'prod', 'price', _status, 'sandbox')
$f$;

DO $$
DECLARE v_n text; v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH v_n IN ARRAY ARRAY['ana', 'bia', 'eva'] LOOP
    INSERT INTO ids VALUES (v_n, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(v_n), 'prova-cobranca-' || pg_temp.id(v_n) || '@teste.invalid', now());
  END LOOP;
  FOREACH v_n IN ARRAY ARRAY['loja', 'loja2'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
    VALUES (ARRAY['barbearia'], pg_temp.id('ana'), 'Prova Cobrança', 'prova-cobranca-' || gen_random_uuid(), now() + interval '10 days', 'America/Sao_Paulo')
    RETURNING id INTO v_loja;
    INSERT INTO ids VALUES (v_n, v_loja);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('ana'), 'owner');
  END LOOP;
  PERFORM pg_temp.assinar('sub_prova_ativa', 'ana', 'loja', 'active');
  PERFORM pg_temp.assinar('sub_prova_atraso', 'ana', 'loja', 'past_due');
  PERFORM pg_temp.assinar('sub_prova_morta', 'ana', 'loja', 'canceled');
  PERFORM pg_temp.assinar('sub_prova_outra_loja', 'ana', 'loja2', 'active');
END $$;
SET LOCAL session_replication_role = origin;

-- 1. gravar outra coisa, ou a mesma dona, não mexe na cobrança
UPDATE public.shops SET owner_id = owner_id, name = 'Prova Cobrança 2' WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('sem troca', pg_temp.fila('loja'), '');

-- 2. a troca põe na fila só o que ainda cobra, só desta loja
SELECT pg_temp.trocar('loja', 'bia');
SELECT pg_temp.igual('fila depois da troca', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:pendente sub_prova_atraso:ana:pendente');
SELECT pg_temp.igual('a outra loja da Ana', pg_temp.fila('loja2'), '');

-- a nova dona muda o nome: o aviso à anterior continua com o de antes
UPDATE public.shops SET name = 'Nome da Bia' WHERE id = pg_temp.id('loja');

-- 3. reservar entrega uma vez só; a próxima tentativa fica marcada
CREATE TEMP TABLE r1 ON COMMIT DROP AS SELECT * FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja'));
SELECT pg_temp.igual('reservadas', (SELECT count(*) FROM r1), 2::bigint);
SELECT pg_temp.igual('nome da hora da troca', (SELECT string_agg(DISTINCT nome_da_loja, '|') FROM r1), 'Prova Cobrança 2');
SELECT pg_temp.igual('segunda rodada na hora',
  (SELECT count(*) FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja'))), 0::bigint);
SELECT pg_temp.igual('segue a encerrar', bool_and(public.brizu_cobranca_segue_a_encerrar(id, reserva)), true) FROM r1;
SELECT pg_temp.igual('reserva alheia não vale', bool_or(public.brizu_cobranca_segue_a_encerrar(id, gen_random_uuid())), false) FROM r1;

-- 4. falha fica pendente; reserva errada não grava; sucesso encerra uma vez
SELECT pg_temp.igual('baixa com reserva errada',
  bool_or(public.brizu_concluir_cobranca_a_encerrar(id, gen_random_uuid())), false) FROM r1;
SELECT pg_temp.igual('falha registrada', public.brizu_concluir_cobranca_a_encerrar(id, reserva, 'api_connection_error'), true)
  FROM r1 WHERE referencia = 'sub_prova_atraso';
SELECT pg_temp.igual('encerrada', public.brizu_concluir_cobranca_a_encerrar(id, reserva), true)
  FROM r1 WHERE referencia = 'sub_prova_ativa';
SELECT pg_temp.igual('encerrar duas vezes', public.brizu_concluir_cobranca_a_encerrar(id, reserva), false)
  FROM r1 WHERE referencia = 'sub_prova_ativa';
SELECT pg_temp.igual('depois das baixas', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:encerrada sub_prova_atraso:ana:pendente');

-- 5. o aviso à plataforma: só a partir da 3ª tentativa ou de uma hora
SELECT pg_temp.igual('sem aviso na 1ª falha',
  (SELECT count(*) FROM public.brizu_cobrancas_a_encerrar_presas() p WHERE p.shop_id = pg_temp.id('loja')), 0::bigint);
UPDATE private.brizu_cobranca_a_encerrar SET tentativas = 3 WHERE referencia = 'sub_prova_atraso';
SELECT pg_temp.igual('aviso na 3ª falha',
  (SELECT string_agg(p.referencia || ':' || p.ultimo_erro, ' ') FROM public.brizu_cobrancas_a_encerrar_presas() p
    WHERE p.shop_id = pg_temp.id('loja')), 'sub_prova_atraso:api_connection_error');

-- 6. religada na Stripe: volta para a fila. Quem nunca foi a dona, ou é a dona de agora, não entra
SELECT pg_temp.igual('religada', public.brizu_reabrir_cobranca_a_encerrar(pg_temp.id('loja'), pg_temp.id('ana'), 'sandbox', 'sub_prova_ativa'), true);
SELECT pg_temp.igual('fila depois de religar', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:pendente sub_prova_atraso:ana:pendente');
SELECT pg_temp.igual('estranha', public.brizu_reabrir_cobranca_a_encerrar(pg_temp.id('loja'), pg_temp.id('eva'), 'sandbox', 'sub_estranha'), false);
SELECT pg_temp.igual('dona atual', public.brizu_reabrir_cobranca_a_encerrar(pg_temp.id('loja'), pg_temp.id('bia'), 'sandbox', 'sub_da_bia'), false);

-- a religação no meio de uma tentativa: a baixa dela não fecha a pendência reaberta
CREATE TEMP TABLE r3 ON COMMIT DROP AS SELECT * FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja')) WHERE referencia = 'sub_prova_ativa';
SELECT pg_temp.igual('religada com tentativa em voo', public.brizu_reabrir_cobranca_a_encerrar(pg_temp.id('loja'), pg_temp.id('ana'), 'sandbox', 'sub_prova_ativa'), true);
SELECT pg_temp.igual('baixa da tentativa antiga', public.brizu_concluir_cobranca_a_encerrar(id, reserva), false) FROM r3;
SELECT pg_temp.igual('continua na fila', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:pendente sub_prova_atraso:ana:pendente');

-- com a escrita na Stripe em andamento, a loja não volta para a Ana; terminada a escrita, volta
CREATE TEMP TABLE r4 ON COMMIT DROP AS SELECT * FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja')) WHERE referencia = 'sub_prova_ativa';
SELECT pg_temp.igual('começou a escrever', public.brizu_cobranca_segue_a_encerrar(id, reserva), true) FROM r4;
DO $$
BEGIN
  UPDATE public.shops SET owner_id = pg_temp.id('ana') WHERE id = pg_temp.id('loja');
  RAISE EXCEPTION 'FALHOU: a loja voltou para a anterior no meio da escrita na Stripe';
EXCEPTION WHEN object_in_use THEN NULL;
END $$;
SELECT pg_temp.igual('continua com a Bia', (SELECT owner_id FROM public.shops WHERE id = pg_temp.id('loja')), pg_temp.id('bia'));
SELECT pg_temp.igual('a tentativa segue valendo', public.brizu_concluir_cobranca_a_encerrar(id, reserva, 'api_error'), true) FROM r4;
UPDATE private.brizu_cobranca_a_encerrar SET proxima_em = now() WHERE referencia = 'sub_prova_ativa';

-- 7. A para B para A: o que era da Ana e não foi encerrado volta a ser cobrança legítima; a da Bia entra na fila
CREATE TEMP TABLE r2 ON COMMIT DROP AS SELECT * FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja'));
SELECT pg_temp.assinar('sub_prova_bia', 'bia', 'loja', 'active');
SELECT pg_temp.trocar('loja', 'ana');
SELECT pg_temp.igual('volta para a Ana', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:dispensada sub_prova_atraso:ana:dispensada sub_prova_bia:bia:pendente');
SELECT pg_temp.igual('tentativa em voo perde o direito', bool_or(public.brizu_cobranca_segue_a_encerrar(id, reserva)), false) FROM r2;
SELECT pg_temp.igual('e não consegue dar baixa', bool_or(public.brizu_concluir_cobranca_a_encerrar(id, reserva)), false) FROM r2;
SELECT pg_temp.igual('reabrir contra a dona atual', public.brizu_reabrir_cobranca_a_encerrar(pg_temp.id('loja'), pg_temp.id('ana'), 'sandbox', 'sub_prova_ativa'), false);
-- e de novo para a Bia: a da Ana volta para a fila, a da Bia é dispensada
SELECT pg_temp.trocar('loja', 'bia');
SELECT pg_temp.igual('terceira troca', pg_temp.fila('loja'),
  'sub_prova_ativa:ana:pendente sub_prova_atraso:ana:pendente sub_prova_bia:bia:dispensada');

-- 8. sessão de checkout aberta entra na fila; se já virou assinatura, a assinatura entra no lugar
INSERT INTO public.brizu_checkout_intencoes (shop_id, user_id, price_id, caminho, session_id, ambiente)
VALUES (pg_temp.id('loja2'), pg_temp.id('ana'), 'price', 'app', 'cs_prova', 'sandbox');
SELECT pg_temp.trocar('loja2', 'bia');
SELECT pg_temp.igual('fila com sessão', pg_temp.fila('loja2'), 'cs_prova:ana:pendente sub_prova_outra_loja:ana:pendente');
SELECT pg_temp.igual('sessão paga', public.brizu_concluir_cobranca_a_encerrar(r.id, r.reserva, NULL, false, 'sub_prova_da_sessao'), true)
  FROM public.brizu_reservar_cobrancas_a_encerrar(pg_temp.id('loja2')) r WHERE r.referencia = 'cs_prova';
SELECT pg_temp.igual('assinatura no lugar da sessão', pg_temp.fila('loja2'),
  'cs_prova:ana:encerrada sub_prova_da_sessao:ana:pendente sub_prova_outra_loja:ana:pendente');

-- 9. apagar a loja não apaga a pendência: a Stripe continuaria cobrando
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shops WHERE id = pg_temp.id('loja2');
END $$;
SET LOCAL session_replication_role = origin;
SELECT pg_temp.igual('pendência sobrevive à loja',
  (SELECT count(*) FROM private.brizu_cobranca_a_encerrar WHERE shop_id = pg_temp.id('loja2') AND situacao = 'pendente'), 2::bigint);

-- 10. ataque: visitante e pessoa logada não chamam nenhuma porta nem leem a fila; nem o servidor lê a tabela direto
DO $$
DECLARE v_papel text; v_f record; v_n int := 0;
BEGIN
  FOR v_f IN SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'
                AND p.proname IN ('brizu_reservar_cobrancas_a_encerrar', 'brizu_cobranca_segue_a_encerrar',
                                  'brizu_concluir_cobranca_a_encerrar', 'brizu_reabrir_cobranca_a_encerrar',
                                  'brizu_cobrancas_a_encerrar_presas', 'brizu_agendar_encerramento_de_cobrancas') LOOP
    v_n := v_n + 1;
    FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      PERFORM pg_temp.igual(v_papel || ' executa ' || v_f.f, has_function_privilege(v_papel, v_f.f, 'EXECUTE'), false);
    END LOOP;
    PERFORM pg_temp.igual('service_role executa ' || v_f.f, has_function_privilege('service_role', v_f.f, 'EXECUTE'), true);
  END LOOP;
  PERFORM pg_temp.igual('portas conferidas', v_n, 6);
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.igual(v_papel || ' lê a fila',
      has_table_privilege(v_papel, 'private.brizu_cobranca_a_encerrar', 'SELECT, INSERT, UPDATE, DELETE'), false);
  END LOOP;
END $$;

-- 11. concessão da plataforma: o espelho registra o que a Stripe diz, e o acesso só muda quando ela acaba
CREATE FUNCTION pg_temp.avisar(_status text, _consulta timestamptz) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_gravou boolean;
BEGIN
  -- como o webhook: primeiro a loja, depois o espelho, com o mesmo instante
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT r.gravado INTO v_gravou FROM public.brizu_gravar_estado_assinatura(pg_temp.id('loja'), _status, 'pro', 'monthly',
    now() - interval '1 day', now() + interval '29 days', NULL, NULL, _consulta, 'stripe',
    CASE WHEN _status <> 'active' THEN 'stripe' END) r;
  INSERT INTO public.stripe_subscriptions
    (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment, consultado_em)
  VALUES (pg_temp.id('bia'), pg_temp.id('loja'), 'sub_prova_concessao', 'cus_c', 'prod', 'price', _status, 'sandbox', _consulta)
  ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = excluded.status, consultado_em = excluded.consultado_em;
  RESET ROLE;
  RETURN (SELECT 'loja ' || CASE WHEN v_gravou THEN 'mudou' ELSE 'ficou' END || ' ' || s.plan_status || ', espelho ' || a.status
            FROM public.shops s, public.stripe_subscriptions a
           WHERE s.id = pg_temp.id('loja') AND a.stripe_subscription_id = 'sub_prova_concessao');
END $f$;
SELECT pg_temp.igual('assinou no cartão', pg_temp.avisar('active', now() + interval '1 second'), 'loja mudou active, espelho active');
SELECT public.brizu_criar_override(pg_temp.id('loja'), 'pro', 'manual', 'grant', 'prova', 0, now() + interval '1 year', pg_temp.id('eva'));
SELECT pg_temp.igual('atraso na concessão', pg_temp.avisar('past_due', now() + interval '2 seconds'), 'loja ficou active, espelho past_due');
SELECT pg_temp.igual('cancelou na concessão', pg_temp.avisar('canceled', now() + interval '4 seconds'), 'loja ficou active, espelho canceled');
-- a consulta que começou antes termina depois: não ressuscita
INSERT INTO public.stripe_subscriptions
  (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment, consultado_em)
VALUES (pg_temp.id('bia'), pg_temp.id('loja'), 'sub_prova_concessao', 'cus_c', 'prod', 'price', 'active', 'sandbox', now() + interval '3 seconds')
ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = excluded.status, consultado_em = excluded.consultado_em;
SELECT pg_temp.igual('fora de ordem', (SELECT status FROM public.stripe_subscriptions WHERE stripe_subscription_id = 'sub_prova_concessao'), 'canceled');
-- o app antigo não manda o instante e continua gravando
UPDATE public.stripe_subscriptions SET price_id = 'price2' WHERE stripe_subscription_id = 'sub_prova_concessao';
SELECT pg_temp.igual('sem instante', (SELECT price_id FROM public.stripe_subscriptions WHERE stripe_subscription_id = 'sub_prova_concessao'), 'price2');
-- concessão vencida: vale o aviso da Stripe
UPDATE public.shops SET plan_expires_at = now() - interval '1 day' WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('venceu a concessão', pg_temp.avisar('canceled', now() + interval '5 seconds'), 'loja mudou canceled, espelho canceled');

-- 12. a rotina agendada é a que o portão de deploy exige
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;
  PERFORM pg_temp.igual('agendou', public.brizu_agendar_encerramento_de_cobrancas(), true);
  PERFORM pg_temp.igual('comando da rotina',
    (SELECT j.schedule || ' ' || md5(replace(j.command, chr(13) || chr(10), chr(10))) FROM cron.job j
      WHERE j.jobname = 'brizu-encerrar-cobrancas' AND j.active),
    '*/10 * * * * 8c9325249aa4bbf05c838616e55fb758');
END $$;

DROP FUNCTION pg_temp.trocar(text, text);
ROLLBACK;
