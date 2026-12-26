-- R64 (migração 20261124003335): o limite de profissionais do plano vale em todo caminho.
--   * a dona não passa do limite cadastrando, reativando, reativando em lote, trocando de estabelecimento, pela
--     save_professional_with_services nem pelo servidor;
--   * quem caiu de plano não perde ninguém e edita quem já está ativo, mas não ativa mais ninguém;
--   * plano gratuito e plano desconhecido não ativam; teste grátis e plano sem limite ativam;
--   * o assistente inicial cadastra até o limite e devolve o nome de quem não coube;
--   * a tela Licenças e Planos lê o mesmo limite que o gatilho aplica, e só pelo servidor.
-- Cada pedido roda como a API roda (sessão authenticator, papel e JWT da pessoa), por isso o arquivo vai como
-- supabase_admin (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

-- devolve a primeira coluna da primeira linha, ou erro:<texto da recusa do limite, ou código>
CREATE FUNCTION pg_temp.pede(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql INTO v_ret;
  EXCEPTION
    WHEN check_violation THEN v_ret := 'erro:' || SQLERRM;
    WHEN OTHERS THEN v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid()
  FROM unnest(ARRAY['dona', 'socia', 'loja', 'outra', 'nova', 'nova_pro', 'no_teste', 'ana', 'bia', 'caio', 'davi', 'eva']) AS n;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _nome $f$;
GRANT SELECT ON ids TO authenticator, authenticated, service_role;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'prova-3335-' || id || '@teste.invalid', now(), now(), now()
    FROM ids WHERE nome IN ('dona', 'socia');
  SET LOCAL session_replication_role = origin;
END $$;
INSERT INTO public.shops (id, owner_id, name, slug, business_type, plan, plan_status, trial_ends_at)
SELECT id, pg_temp.id('dona'), 'Prova 3335 ' || nome, 'prova-3335-' || replace(id::text, '-', ''), 'barbearia',
       CASE nome WHEN 'outra' THEN 'enterprise' WHEN 'nova_pro' THEN 'pro' ELSE 'starter' END, 'active', now() - interval '1 day'
  FROM ids WHERE nome IN ('loja', 'outra', 'nova', 'nova_pro');
INSERT INTO public.shops (id, owner_id, name, slug, business_type, plan, plan_status, trial_ends_at)
SELECT id, pg_temp.id('dona'), 'Prova 3335 novo', 'prova-3335-' || replace(id::text, '-', ''), 'barbearia', 'free', 'active',
       now() + interval '7 days' FROM ids WHERE nome = 'no_teste';
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT id, pg_temp.id('socia'), 'admin' FROM ids WHERE nome IN ('loja', 'outra', 'nova', 'nova_pro')
ON CONFLICT DO NOTHING;

INSERT INTO public.services (shop_id, name, duration_minutes, price)
SELECT id, 'Corte', 30, 50 FROM ids WHERE nome IN ('nova', 'nova_pro', 'no_teste');

CREATE FUNCTION pg_temp.plano(_plano text, _teste interval DEFAULT '-1 day') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  UPDATE public.shops SET plan = _plano, trial_ends_at = now() + _teste WHERE id = pg_temp.id('loja');
  PERFORM set_config('request.jwt.claims', '', true);
END $f$;
CREATE FUNCTION pg_temp.ativos() RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT count(*)::text FROM public.professionals WHERE shop_id = pg_temp.id('loja') AND active
$f$;
CREATE FUNCTION pg_temp.cadastra(_quem text, _nome text, _ativo boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'INSERT INTO public.professionals (id, shop_id, name, active) VALUES (%L, %L, %L, %L) RETURNING ''gravou''',
    pg_temp.id(_nome), pg_temp.id('loja'), _nome, _ativo))
$f$;
CREATE FUNCTION pg_temp.muda(_quem text, _nome text, _campos text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'UPDATE public.professionals SET %s WHERE id = %L RETURNING ''gravou''', _campos, pg_temp.id(_nome)))
$f$;

SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  recusa constant text := 'erro:limite_de_profissionais';
BEGIN
  -- 1) plano de 1 profissional: o ataque da lista (cadastra, desativa, cadastra outro, reativa todos)
  PERFORM pg_temp.confere('primeiro cabe', pg_temp.cadastra('dona', 'ana', true), 'gravou');
  PERFORM pg_temp.confere('segundo não cabe', pg_temp.cadastra('dona', 'bia', true), recusa);
  PERFORM pg_temp.confere('segundo inativo cabe', pg_temp.cadastra('dona', 'bia', false), 'gravou');
  PERFORM pg_temp.confere('dona não reativa', pg_temp.muda('dona', 'bia', 'active = true'), recusa);
  PERFORM pg_temp.confere('sócia não reativa', pg_temp.muda('socia', 'bia', 'active = true'), recusa);
  PERFORM pg_temp.confere('desativa a primeira', pg_temp.muda('dona', 'ana', 'active = false'), 'gravou');
  PERFORM pg_temp.confere('ativa a segunda', pg_temp.muda('dona', 'bia', 'active = true'), 'gravou');
  PERFORM pg_temp.confere('reativar todos', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'UPDATE public.professionals SET active = true WHERE shop_id = %L RETURNING ''gravou''', pg_temp.id('loja'))), recusa);

  -- 2) em lote, no cadastro e na reativação, dentro de um comando só
  PERFORM pg_temp.confere('desativa a segunda', pg_temp.muda('dona', 'bia', 'active = false'), 'gravou');
  PERFORM pg_temp.confere('lote de cadastro', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'INSERT INTO public.professionals (id, shop_id, name) VALUES (%L, %L, ''caio''), (%L, %L, ''davi'') RETURNING ''gravou''',
    pg_temp.id('caio'), pg_temp.id('loja'), pg_temp.id('davi'), pg_temp.id('loja'))), recusa);
  PERFORM pg_temp.confere('lote de reativação', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'UPDATE public.professionals SET active = true WHERE shop_id = %L RETURNING ''gravou''', pg_temp.id('loja'))), recusa);

  -- 3) por funções que gravam por cima da RLS, e pelo servidor
  PERFORM pg_temp.confere('ativa a primeira', pg_temp.muda('dona', 'ana', 'active = true'), 'gravou');
  PERFORM pg_temp.confere('save_professional cadastra', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'SELECT services_count FROM public.save_professional_with_services(%L, NULL, ''Caio'', NULL, NULL, 0, true, NULL, NULL)',
    pg_temp.id('loja'))), recusa);
  PERFORM pg_temp.confere('save_professional reativa', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'SELECT services_count FROM public.save_professional_with_services(%L, %L, ''Bia'', NULL, NULL, 0, true, NULL, NULL)',
    pg_temp.id('loja'), pg_temp.id('bia'))), recusa);
  PERFORM pg_temp.confere('servidor reativa', pg_temp.pede('service_role', NULL, format(
    'UPDATE public.professionals SET active = true WHERE id = %L RETURNING ''gravou''', pg_temp.id('bia'))), recusa);

  -- 4) trazer gente ativa de outro estabelecimento
  PERFORM pg_temp.confere('cadastra no outro', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'INSERT INTO public.professionals (id, shop_id, name) VALUES (%L, %L, ''eva'') RETURNING ''gravou''',
    pg_temp.id('eva'), pg_temp.id('outra'))), 'gravou');
  PERFORM pg_temp.confere('troca de estabelecimento', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'UPDATE public.professionals SET shop_id = %L WHERE id = %L RETURNING ''gravou''',
    pg_temp.id('loja'), pg_temp.id('eva'))), recusa);
  PERFORM pg_temp.confere('ficou uma ativa', pg_temp.ativos(), '1');
END $$;
RESET SESSION AUTHORIZATION;

-- 5) assinou o plano de até 5, encheu e caiu para o de 1: ninguém sai, todos editam, ninguém entra
SELECT pg_temp.plano('pro');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('cabe no plano maior', pg_temp.muda('dona', 'bia', 'active = true'), 'gravou');
  PERFORM pg_temp.confere('cabe a terceira', pg_temp.cadastra('dona', 'caio', true), 'gravou');
  PERFORM pg_temp.confere('entra inativa', pg_temp.cadastra('dona', 'davi', false), 'gravou');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.plano('starter');
SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  recusa constant text := 'erro:limite_de_profissionais';
BEGIN
  PERFORM pg_temp.confere('ninguém é desativado', pg_temp.ativos(), '3');
  PERFORM pg_temp.confere('edita acima do limite', pg_temp.muda('dona', 'caio',
    'name = ''Caio Novo'', photo_url = ''foto'', commission_pct = 40, active = true'), 'gravou');
  PERFORM pg_temp.confere('não ativa mais', pg_temp.muda('dona', 'davi', 'active = true'), recusa);
  PERFORM pg_temp.confere('desativar uma não abre vaga', pg_temp.muda('dona', 'caio', 'active = false'), 'gravou');
  PERFORM pg_temp.confere('ainda acima', pg_temp.muda('dona', 'davi', 'active = true'), recusa);
END $$;
RESET SESSION AUTHORIZATION;

-- 6) gratuito fora do teste, plano desconhecido, teste grátis e plano sem limite
SELECT pg_temp.plano('plano-que-nao-existe');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('desconhecido não ativa', pg_temp.muda('dona', 'davi', 'active = true'), 'erro:limite_de_profissionais');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.plano('free');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('gratuito pelo servidor', pg_temp.pede('service_role', NULL, format(
    'UPDATE public.professionals SET active = true WHERE id = %L RETURNING ''gravou''', pg_temp.id('davi'))),
    'erro:limite_de_profissionais');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.plano('free', '3 days');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('teste grátis ativa', pg_temp.muda('dona', 'davi', 'active = true'), 'gravou');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.plano('enterprise');
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('sem limite ativa', pg_temp.muda('dona', 'caio', 'active = true'), 'gravou');
END $$;
RESET SESSION AUTHORIZATION;

-- linha incluída com limite vazio libera (teste vigente e enterprise); linha não incluída (free, com ou sem teste
-- vencido) e linha ausente recusam. Cada estabelecimento cadastra três pessoas ativas pela API. No gratuito, a
-- barreira de plano sem escrita recusa antes (42501); pelo servidor, que passa por cima dela, quem recusa é o limite.
CREATE TEMP TABLE situacoes (id uuid DEFAULT gen_random_uuid(), plano text, teste interval, esperado text) ON COMMIT DROP;
INSERT INTO situacoes (plano, teste, esperado)
VALUES ('free', interval '3 days', 'gravou'),
       ('free', interval '-1 second', 'erro:42501'),
       ('free', NULL, 'erro:42501'),
       ('enterprise', NULL, 'gravou'),
       ('pro', NULL, 'gravou'),
       ('starter', NULL, 'erro:limite_de_profissionais'),
       ('growth', NULL, 'erro:limite_de_profissionais');
GRANT SELECT ON situacoes TO authenticator;
DELETE FROM public.plan_entitlements WHERE feature = 'profissionais_limite' AND tier = 'growth';
INSERT INTO public.shops (id, owner_id, name, slug, business_type, plan, plan_status, trial_ends_at)
SELECT id, pg_temp.id('dona'), 'Prova 3335', 'prova-3335-' || replace(id::text, '-', ''), 'barbearia', plano, 'active', now() + teste
  FROM situacoes;
SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  s record;
  tres constant text := 'INSERT INTO public.professionals (shop_id, name) '
    'SELECT %L, n FROM unnest(ARRAY[''Um'', ''Dois'', ''Três'']) n RETURNING ''gravou''';
BEGIN
  FOR s IN SELECT * FROM situacoes LOOP
    PERFORM pg_temp.confere(format('três ativos em %s, teste %s', s.plano, s.teste),
      pg_temp.pede('authenticated', pg_temp.id('dona'), format(tres, s.id)), s.esperado);
    IF s.esperado <> 'gravou' THEN
      PERFORM pg_temp.confere(format('três ativos pelo servidor em %s, teste %s', s.plano, s.teste),
        pg_temp.pede('service_role', NULL, format(tres, s.id)), 'erro:limite_de_profissionais');
    END IF;
  END LOOP;
  -- estabelecimento novo, no teste grátis, pelo assistente inicial: ninguém fica de fora
  PERFORM pg_temp.confere('assistente no teste grátis', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'SELECT public.brizu_assistente_equipe(%L, true, ''Dona'', ARRAY[''Zeca'', ''Lia'', ''Rui'']) ->> ''nao_criados''',
    pg_temp.id('no_teste'))), '[]');
END $$;
RESET SESSION AUTHORIZATION;

-- 7) a concessão vigente vale como limite
SELECT pg_temp.plano('starter');
INSERT INTO public.subscription_overrides (shop_id, granted_by, new_plan, source, action, active)
VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'pro', 'manual', 'grant', true);
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('desativa', pg_temp.muda('dona', 'caio', 'active = false'), 'gravou');
  PERFORM pg_temp.confere('concessão ativa', pg_temp.muda('dona', 'caio', 'active = true'), 'gravou');
END $$;
RESET SESSION AUTHORIZATION;

-- 8) o assistente inicial cadastra até o limite e diz quem não coube
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('assistente para no limite', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'SELECT public.brizu_assistente_equipe(%L, true, ''Dona'', ARRAY[''Zeca'']) ->> ''nao_criados''', pg_temp.id('nova'))),
    '["Zeca"]');
  PERFORM pg_temp.confere('assistente para no limite do plano pago de cinco', pg_temp.pede('authenticated', pg_temp.id('dona'), format(
    'SELECT public.brizu_assistente_equipe(%L, true, ''Dona'', ARRAY[''A1'', ''A2'', ''A3'', ''A4'', ''A5'', ''A6'']) ->> ''nao_criados''',
    pg_temp.id('nova_pro'))), '["A5", "A6"]');

  -- 9) a tela da plataforma lê o mesmo limite, e a API não chama a função dela
  PERFORM pg_temp.confere('uso pela concessão', pg_temp.pede('service_role', NULL, format(
    'SELECT profissionais_ativos || ''/'' || profissionais_limite FROM public.brizu_uso_das_licencas(now()) WHERE id = %L',
    pg_temp.id('loja'))), '4/5');
  PERFORM pg_temp.confere('uso sem limite', pg_temp.pede('service_role', NULL, format(
    'SELECT profissionais_ativos || ''/'' || coalesce(profissionais_limite::text, ''sem'') FROM public.brizu_uso_das_licencas(now()) WHERE id = %L',
    pg_temp.id('outra'))), '1/sem');
  PERFORM pg_temp.confere('a dona não lê o uso', pg_temp.pede('authenticated', pg_temp.id('dona'),
    'SELECT count(*) FROM public.brizu_uso_das_licencas(now())'), 'erro:42501');
END $$;
RESET SESSION AUTHORIZATION;

-- 10) todo plano vendido tem limite cadastrado nos dois ramos (vazio só no que não tem limite)
SELECT pg_temp.confere('planos vendidos com limite', string_agg(e.vertical || '/' || e.tier || '=' ||
         coalesce(e.limit_value::text, 'sem'), ' ' ORDER BY e.vertical, e.limit_value),
         'BARBER/starter=1 BARBER/pro=5 BARBER/premium=15 BARBER/enterprise=sem '
         'BEAUTY/starter=1 BEAUTY/pro=5 BEAUTY/premium=15 BEAUTY/enterprise=sem')
  FROM public.plan_entitlements e
 WHERE e.feature = 'profissionais_limite' AND e.included AND e.tier IN ('starter', 'pro', 'premium', 'enterprise');

ROLLBACK;
