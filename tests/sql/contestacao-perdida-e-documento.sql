-- R64 (migração 20261124003446): documento informado depois do teste conta, e a contestação perdida deixa rastro.
--   * o ataque: usar o teste, esperar acabar, só então informar o CNPJ e repetir com outra conta;
--   * quem nasce com plano pago e o importado reivindicado sem teste também registram o documento;
--   * a assinatura nova com o documento ou o cartão de uma contestação perdida aparece para a plataforma, sem bloquear;
--   * o estabelecimento vendido não marca o documento de quem comprou; o apagado continua marcado;
--   * o que chega é conferido com o banco: assinatura desconhecida não entra, e dado diferente falha sem gravar nada;
--   * a revertida sai do registro, repetir não empurra o prazo de 24 meses, a rotina apaga, e a API não lê as tabelas.
-- Cada pedido roda como a API roda (sessão authenticator), por isso o arquivo vai como supabase_admin
-- (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.pede(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql INTO v_ret;
  EXCEPTION WHEN OTHERS THEN v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE pessoas (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO pessoas (nome) SELECT unnest(ARRAY['ana', 'bia', 'caio', 'davi', 'eva', 'flora', 'gil', 'hugo', 'admin',
  'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'cliente', 'estranho']);
GRANT SELECT ON pessoas TO authenticator, authenticated, service_role;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM pessoas WHERE nome = _nome $f$;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', nome || '-3446@teste.invalid', now(), now(), now()
  FROM pessoas;
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.loja(_quem text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT id FROM public.shops WHERE slug = 'prova-3446-' || _quem
$f$;
CREATE FUNCTION pg_temp.teste(_quem text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT CASE WHEN trial_ends_at IS NULL THEN 'sem teste'
              WHEN trial_ends_at > now() + interval '6 days' THEN 'com teste'
              WHEN trial_ends_at > now() + interval '2 days' THEN 'três dias' ELSE 'acabou' END
    FROM public.shops WHERE slug = 'prova-3446-' || _quem
$f$;
CREATE FUNCTION pg_temp.cria(_quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  v := pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'SELECT public.brizu_criar_empresa(%L, %L, ARRAY[''barbearia''])::text', 'Prova ' || _quem, 'prova-3446-' || _quem));
  IF v LIKE 'erro:%' THEN RETURN v; END IF;
  RETURN pg_temp.teste(_quem);
END $f$;
CREATE FUNCTION pg_temp.documento(_quem text, _cnpj text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'UPDATE public.shops SET cnpj = %L WHERE slug = %L RETURNING ''gravou''', _cnpj, 'prova-3446-' || _quem))
$f$;
CREATE FUNCTION pg_temp.insere(_quem text, _dono text, _cnpj text, _plano text, _origem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('service_role', NULL, format(
    'INSERT INTO public.shops (owner_id, name, slug, cnpj, plan, plan_status, claim_status, trial_ends_at, ramos) VALUES (%L, %L, %L, %L, %L, ''active'', %L, NULL, ''{barbearia}'') RETURNING ''gravou''',
    pg_temp.id(_dono), 'Prova ' || _quem, 'prova-3446-' || _quem, _cnpj, _plano, _origem))
$f$;
CREATE FUNCTION pg_temp.acaba(_quem text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '1 day' WHERE slug = 'prova-3446-' || _quem;
  SET LOCAL session_replication_role = origin;
END $f$;

-- 1) o ataque: o documento entra depois que o teste acaba; na outra conta, ele já conta como usado
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('ana', pg_temp.cria('ana'), 'com teste');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.acaba('ana');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('ana informa depois', pg_temp.documento('ana', '11222333000181'), 'gravou');
  PERFORM pg_temp.confere('o teste dela não volta', pg_temp.teste('ana'), 'acabou');
  PERFORM pg_temp.confere('bia', pg_temp.cria('bia'), 'com teste');
  PERFORM pg_temp.confere('bia informa o mesmo', pg_temp.documento('bia', '11222333000262'), 'gravou');
  PERFORM pg_temp.confere('o de bia cai para 3 dias', pg_temp.teste('bia'), 'três dias');
  -- 2) nasceu pago, sem teste: o documento dele conta
  PERFORM pg_temp.confere('caio nasce pago', pg_temp.insere('caio', 'caio', '22333444000181', 'pro', 'claimed'), 'gravou');
  PERFORM pg_temp.confere('davi', pg_temp.cria('davi'), 'com teste');
  PERFORM pg_temp.confere('davi informa o de caio', pg_temp.documento('davi', '22333444000181'), 'gravou');
  PERFORM pg_temp.confere('o de davi cai para 3 dias', pg_temp.teste('davi'), 'três dias');
  -- 3) importado, sem teste a dar: conta quando ganha responsável, não antes
  PERFORM pg_temp.confere('importa', pg_temp.insere('imp', 'admin', '33444555000181', 'free', 'imported'), 'gravou');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('importar não registra', count(*)::text, '0') FROM private.brizu_testes_gratis
 WHERE estabelecimento = pg_temp.loja('imp');
INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at)
VALUES (pg_temp.loja('imp'), 'prova-3446-imp', 'active', now() + interval '1 day');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('eva assume', pg_temp.pede('service_role', NULL, format(
    'SELECT ok::text || coalesce(error, '''') FROM public.redeem_shop_claim_invite(''prova-3446-imp'', %L, ''{barbearia}'')', pg_temp.id('eva'))), 'true');
  PERFORM pg_temp.confere('flora', pg_temp.cria('flora'), 'com teste');
  PERFORM pg_temp.confere('flora informa o de eva', pg_temp.documento('flora', '33444555000181'), 'gravou');
  PERFORM pg_temp.confere('o de flora cai para 3 dias', pg_temp.teste('flora'), 'três dias');
  PERFORM pg_temp.confere('gil', pg_temp.cria('gil'), 'com teste');
  PERFORM pg_temp.confere('gil informa o dele', pg_temp.documento('gil', '44555666000181'), 'gravou');
  PERFORM pg_temp.confere('documento novo não corta', pg_temp.teste('gil'), 'com teste');
END $$;
RESET SESSION AUTHORIZATION;

-- a equipe e a cliente do estabelecimento de ana
SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.loja('ana'), pg_temp.id(m.nome), m.papel::public.member_role
  FROM (VALUES ('socia', 'owner'), ('administracao', 'admin'), ('gerencia', 'manager'), ('recepcao', 'reception'), ('profissional', 'professional')) AS m(nome, papel);
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.loja('ana'), 'Cliente', '61900003446', pg_temp.id('cliente'));
SET LOCAL session_replication_role = origin;

-- 4) contestação perdida: sub_caio (documento e cartão A) e sub_hugo, de quem vendeu o estabelecimento a gil (cartão B)
INSERT INTO public.stripe_subscriptions (stripe_subscription_id, user_id, shop_id, stripe_customer_id, product_id, price_id, status)
SELECT 'sub_' || v.nome, pg_temp.id(v.quem), pg_temp.loja(v.loja), 'cus_' || v.nome, 'p', 'p', v.situacao
  FROM (VALUES ('caio', 'caio', 'caio', 'canceled'), ('hugo', 'hugo', 'gil', 'canceled'), ('ana', 'ana', 'ana', 'canceled'),
               ('davi', 'davi', 'davi', 'active'), ('flora', 'flora', 'flora', 'canceled'), ('gil', 'gil', 'gil', 'active'),
               ('bia', 'bia', 'bia', 'active')) AS v(nome, quem, loja, situacao);
CREATE FUNCTION pg_temp.perdida(_id text, _assinatura text, _cartao text, _dias integer DEFAULT 30) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('contestacao', _id, 'assinatura', _assinatura, 'cartao', _cartao,
                            'aberta_em', now() - make_interval(days => _dias))
$f$;
CREATE FUNCTION pg_temp.nova(_quem text, _cartao text, _dias integer DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('assinatura', 'sub_' || _quem, 'cartao', _cartao, 'criada_em', now() - make_interval(days => _dias))
$f$;
CREATE FUNCTION pg_temp.conferir(_perdidas jsonb, _assinaturas jsonb, _revertidas text[] DEFAULT '{}') RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.pede('service_role', NULL, format(
    'SELECT coalesce(string_agg(assinatura || ''='' || dado, '','' ORDER BY assinatura), ''nenhuma'')
       FROM public.brizu_conferir_contestacoes_perdidas(%L, %L, %L)', _perdidas, _revertidas, _assinaturas))
$f$;
CREATE FUNCTION pg_temp.as_duas() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_array(pg_temp.perdida('dp_1', 'sub_caio', 'cartao-a'), pg_temp.perdida('dp_2', 'sub_hugo', 'cartao-b'))
$f$;
CREATE FUNCTION pg_temp.registro() RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT coalesce(string_agg(contestacao || ':' || tipo, ',' ORDER BY contestacao, tipo), 'vazio')
    FROM private.brizu_contestacoes_perdidas
$f$;
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('registra as duas', pg_temp.conferir(pg_temp.as_duas(), '[]'), 'nenhuma');
  PERFORM pg_temp.confere('do vendido, só o cartão', pg_temp.registro(), 'dp_1:cartao,dp_1:documento,dp_2:cartao');
  -- sub_flora foi cancelada antes da conferência: avisa do mesmo jeito
  PERFORM pg_temp.confere('documento, cartão e nada', pg_temp.conferir(pg_temp.as_duas(), jsonb_build_array(
    pg_temp.nova('davi', NULL), pg_temp.nova('flora', 'cartao-a'), pg_temp.nova('gil', 'cartao-c'))),
    'sub_davi=documento,sub_flora=cartao');
  PERFORM pg_temp.confere('os dois iguais: uma linha', pg_temp.conferir('[]', jsonb_build_array(pg_temp.nova('davi', 'cartao-a'))),
    'sub_davi=documento');
  PERFORM pg_temp.confere('o cartão de quem vendeu', pg_temp.conferir('[]', jsonb_build_array(pg_temp.nova('flora', 'cartao-b'))),
    'sub_flora=cartao');
  PERFORM pg_temp.confere('anterior à contestação não conta',
    pg_temp.conferir('[]', jsonb_build_array(pg_temp.nova('davi', 'cartao-a', 60))), 'nenhuma');
  PERFORM pg_temp.confere('ninguém é bloqueado', pg_temp.teste('gil'), 'com teste');

  -- 5) o que chega é conferido com o banco
  PERFORM pg_temp.confere('assinatura desconhecida não entra',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_x', 'sub_inventada', 'cartao-x')), '[]'), 'nenhuma');
  PERFORM pg_temp.confere('assinatura nova desconhecida não gera aviso', pg_temp.conferir('[]', jsonb_build_array(
    jsonb_build_object('assinatura', 'sub_inventada', 'cartao', 'cartao-a', 'criada_em', now()))), 'nenhuma');
  PERFORM pg_temp.confere('mesma contestação, outra assinatura',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_1', 'sub_gil', 'cartao-a')), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('mesma contestação, outro cartão',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_1', 'sub_caio', 'cartao-z')), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('mesma contestação, outra data',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_1', 'sub_caio', 'cartao-a', 5)), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('perdida e revertida ao mesmo tempo',
    pg_temp.conferir(pg_temp.as_duas(), '[]', ARRAY['dp_1']), 'erro:22023');
  PERFORM pg_temp.confere('uma errada desfaz a certa que veio junto', pg_temp.conferir(jsonb_build_array(
    pg_temp.perdida('dp_y', 'sub_davi', 'cartao-y'), pg_temp.perdida('dp_1', 'sub_gil', 'cartao-a')), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('nada mudou', pg_temp.registro(), 'dp_1:cartao,dp_1:documento,dp_2:cartao');
  -- só o servidor consulta: nenhum papel do estabelecimento de ana, nem cliente, estranho ou visitante sem conta
  PERFORM pg_temp.confere('não consulta: ' || q.papel, pg_temp.pede(CASE q.papel WHEN 'visitante' THEN 'anon' ELSE 'authenticated' END,
            pg_temp.id(q.nome), 'SELECT count(*) FROM public.brizu_conferir_contestacoes_perdidas(''[]'', ''{}'', ''[]'')'), 'erro:42501')
     FROM (VALUES ('dona', 'ana'), ('sócia', 'socia'), ('administração', 'administracao'), ('gerência', 'gerencia'), ('recepção', 'recepcao'),
                  ('profissional', 'profissional'), ('cliente', 'cliente'), ('estranho', 'estranho'), ('visitante', NULL)) AS q(papel, nome);
  PERFORM pg_temp.confere(t || ' fechada', pg_temp.pede('service_role', NULL, 'SELECT count(*) FROM private.' || t), 'erro:42501')
    FROM unnest(ARRAY['brizu_contestacoes_perdidas', 'brizu_assinaturas_de_quem_saiu']) AS t;
END $$;
RESET SESSION AUTHORIZATION;
-- o aviso já gravado liga dp_3 a sub_caio, no estabelecimento de caio
INSERT INTO public.payment_provider_events (provider, event_id, event_type, shop_id, processing_status)
VALUES ('plano_desfeito', 'sub_caio:dp_3', 'contestacao_perdida', pg_temp.loja('caio'), 'processed'),
       ('plano_desfeito', 'sub_davi:dp_4', 'contestacao_perdida', pg_temp.loja('caio'), 'processed');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('o registro diz outra assinatura',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_3', 'sub_gil', NULL)), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('o registro diz outro estabelecimento',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_4', 'sub_davi', NULL)), '[]'), 'erro:22023');
  PERFORM pg_temp.confere('a que combina entra',
    pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_3', 'sub_caio', NULL)), '[]'), 'nenhuma');
  PERFORM pg_temp.confere('só pelo documento', pg_temp.registro(), 'dp_1:cartao,dp_1:documento,dp_2:cartao,dp_3:documento');
  PERFORM pg_temp.confere('sai a revertida', pg_temp.conferir('[]', '[]', ARRAY['dp_3']), 'nenhuma');
END $$;
RESET SESSION AUTHORIZATION;

-- 6) o ataque: apagar o estabelecimento antes de a contestação ser conferida, e voltar com o mesmo documento
DELETE FROM public.shops WHERE slug = 'prova-3446-ana';
SELECT pg_temp.confere('a assinatura some do espelho', count(*)::text, '0')
  FROM public.stripe_subscriptions WHERE stripe_subscription_id = 'sub_ana';
SELECT pg_temp.confere('fica só o resumo', (documento = private.brizu_resumo_do_teste('documento', 'cnpj:11222333'))::text, 'true')
  FROM private.brizu_assinaturas_de_quem_saiu WHERE assinatura = 'sub_ana';
-- ou passá-lo a outra pessoa: vale o documento de quem pagou, não o de quem recebeu
UPDATE public.shops SET owner_id = pg_temp.id('hugo') WHERE slug = 'prova-3446-flora';
UPDATE public.shops SET cnpj = '55666777000181' WHERE slug = 'prova-3446-flora';
SELECT pg_temp.confere('passado adiante', (documento = private.brizu_resumo_do_teste('documento', 'cnpj:33444555'))::text, 'true')
  FROM private.brizu_assinaturas_de_quem_saiu WHERE assinatura = 'sub_flora';
DELETE FROM public.stripe_subscriptions WHERE stripe_subscription_id = 'sub_hugo';
SELECT pg_temp.confere('conta de quem vendeu apagada: sem documento', (documento IS NULL)::text, 'true')
  FROM private.brizu_assinaturas_de_quem_saiu WHERE assinatura = 'sub_hugo';
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('apagado não escapa', pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_5', 'sub_ana', NULL)),
  jsonb_build_array(pg_temp.nova('bia', NULL))), 'sub_bia=documento');
SELECT pg_temp.confere('nem quem passou adiante', pg_temp.conferir(jsonb_build_array(pg_temp.perdida('dp_6', 'sub_flora', NULL)), '[]'),
  'nenhuma');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('documento de quem pagou', string_agg(tipo, ','), 'documento') FROM private.brizu_contestacoes_perdidas
 WHERE contestacao = 'dp_6' AND resumo = private.brizu_resumo_do_teste('documento', 'cnpj:33444555');
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('tira as duas', pg_temp.conferir('[]', '[]', ARRAY['dp_5', 'dp_6']), 'nenhuma');
RESET SESSION AUTHORIZATION;

-- 7) nada legível guardado
SELECT pg_temp.confere('só resumo de 32 bytes, que não se refaz sem o segredo', count(*)::text, '0')
  FROM private.brizu_contestacoes_perdidas
 WHERE octet_length(resumo) <> 32 OR resumo IN (sha256(convert_to('cartao:cartao-a', 'UTF8')), sha256(convert_to('cartao-a', 'UTF8')));

-- 8) o registro do teste já venceu, o da contestação não: o documento ainda não ganha outro teste
DELETE FROM private.brizu_testes_gratis WHERE estabelecimento = pg_temp.loja('caio');
SELECT pg_temp.confere('contestação segura o documento',
         private.brizu_documento_de_outro_teste(pg_temp.loja('gil'), '22333444000181')::text, 'true');

-- 9) repetir não empurra o prazo; a rotina apaga no prazo de cada um; a revertida sai na hora
UPDATE private.brizu_contestacoes_perdidas SET perdida_em = now() - interval '23 months' WHERE contestacao = 'dp_1';
UPDATE private.brizu_contestacoes_perdidas SET perdida_em = now() - interval '25 months' WHERE contestacao = 'dp_2';
UPDATE private.brizu_assinaturas_de_quem_saiu SET saiu_em = now() - interval '401 days' WHERE assinatura = 'sub_ana';
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('repetir', pg_temp.conferir(pg_temp.as_duas(), '[]'), 'nenhuma');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('o prazo é o da perda', count(*)::text, '0') FROM private.brizu_contestacoes_perdidas
 WHERE perdida_em > now() - interval '22 months';
SELECT private.brizu_apagar_testes_gratis_antigos();
SELECT pg_temp.confere('só a vencida saiu', pg_temp.registro(), 'dp_1:cartao,dp_1:documento');
SELECT pg_temp.confere('assinatura apagada há mais de 400 dias sai', string_agg(assinatura, ','), 'sub_hugo')
  FROM private.brizu_assinaturas_de_quem_saiu WHERE assinatura IN ('sub_ana', 'sub_hugo');
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('revertida', pg_temp.conferir('[]', jsonb_build_array(pg_temp.nova('davi', 'cartao-a')), ARRAY['dp_1']),
         'nenhuma');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('sai do registro', pg_temp.registro(), 'vazio');

ROLLBACK;
