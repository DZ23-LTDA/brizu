-- Verificação da vitrine pública da loja (migração 20261124001640). Roda numa
-- transação e DESFAZ tudo. Só em banco local: npm run test:db-local (roda como
-- supabase_admin para fazer SET SESSION AUTHORIZATION authenticator, como a API).
--
-- Prova:
--   * anon e usuário logado sem vínculo recebem, pela função, só recompensas e
--     planos ATIVOS da loja publicada, só com campos de vitrine (sem id,
--     shop_id, service_id nem datas; a recompensa diz o nível mínimo);
--   * loja não publicada (fora da projeção pública) devolve NULL;
--   * pacotes: só os ativos; nomes de serviço só quando todos são públicos;
--   * as tabelas continuam fechadas: anon e o estranho não leem
--     loyalty_rewards, subscription_plans nem service_packages direto.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-vitrine@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'estranho-vitrine@teste.invalid', now(), now(), now());

-- Loja PUBLICADA (entra na projeção pública: visível, reivindicada, ramo barbearia)
-- e loja OCULTA (marketplace_visible = false).
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, business_type, claim_status, marketplace_visible) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000f1', 'Vitrine Publicada', 'verif-vitrine-publicada', 'active', 'barbearia', 'claimed', true),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000f1', 'Vitrine Oculta', 'verif-vitrine-oculta', 'active', 'barbearia', 'claimed', false);

INSERT INTO public.loyalty_rewards (shop_id, name, description, kind, cost_points, active, min_tier) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'Corte grátis', 'Um corte por 100 pontos', 'service', 100, true, 'gold'),
  ('00000000-0000-4000-8000-0000000000b1', 'Recompensa inativa', null, 'discount', 50, false, 'bronze'),
  ('00000000-0000-4000-8000-0000000000b2', 'Da loja oculta', null, 'discount', 10, true, 'bronze');

INSERT INTO public.subscription_plans (shop_id, name, description, price_cents, billing_cycle, active) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'Clube mensal', 'Cortes à vontade', 9900, 'monthly', true),
  ('00000000-0000-4000-8000-0000000000b1', 'Plano inativo', null, 5000, 'monthly', false),
  ('00000000-0000-4000-8000-0000000000b2', 'Plano da oculta', null, 5000, 'monthly', true);

-- Pacotes (service_packages). s1 e s2 públicos; s3 ativo mas OCULTO do público.
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1', 'Corte', 50, 30, true, true),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000b1', 'Barba', 40, 30, true, true),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000b1', 'Servico secreto', 10, 30, true, false);

INSERT INTO public.service_packages (shop_id, name, description, price_cents, validity_days, total_sessions, service_ids, active) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'Pacote publico', 'Corte e barba', 15000, 90, 4,
     ARRAY['00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000a2']::uuid[], true),
  ('00000000-0000-4000-8000-0000000000b1', 'Pacote com oculto', null, 12000, 60, 3,
     ARRAY['00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000a3']::uuid[], true),
  ('00000000-0000-4000-8000-0000000000b1', 'Pacote sem validade', null, 20000, null, 5,
     ARRAY['00000000-0000-4000-8000-0000000000a2']::uuid[], true),
  ('00000000-0000-4000-8000-0000000000b1', 'Pacote inativo', null, 9000, 30, 2,
     ARRAY['00000000-0000-4000-8000-0000000000a1']::uuid[], false);

INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible) VALUES
  ('00000000-0000-4000-8000-0000000000a4', '00000000-0000-4000-8000-0000000000b2', 'Corte da oculta', 50, 30, true, true);
INSERT INTO public.service_packages (shop_id, name, price_cents, validity_days, total_sessions, service_ids, active) VALUES
  ('00000000-0000-4000-8000-0000000000b2', 'Pacote da oculta', 9000, 30, 2,
     ARRAY['00000000-0000-4000-8000-0000000000a4']::uuid[], true);

-- Ramo do PRÉ-CADASTRO reivindicado (a outra metade da projeção): a página usa o
-- slug do pré-cadastro e "publicado" vem de pre_registered_businesses.status.
--   b3: pré-cadastro PUBLISHED, loja visível      -> vitrine
--   b4: pré-cadastro CLAIMED (não publicado)      -> NULL
--   b5: pré-cadastro PUBLISHED, loja OCULTA       -> NULL
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, business_type, claim_status, marketplace_visible) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000f1', 'Pre Publicado', 'verif-loja-pre-publicado', 'active', 'barbearia', 'claimed', true),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b4', '00000000-0000-4000-8000-0000000000f1', 'Pre Rascunho', 'verif-loja-pre-rascunho', 'active', 'barbearia', 'claimed', true),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b5', '00000000-0000-4000-8000-0000000000f1', 'Pre Oculto', 'verif-loja-pre-oculto', 'active', 'barbearia', 'claimed', false);

INSERT INTO public.marketplace_imports (id, created_by, filename, vertical) VALUES
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000f1', 'verif-vitrine.csv', 'BARBER');

INSERT INTO public.pre_registered_businesses
  (import_id, source, source_url, slug, status, identity_classification, record_hash, name, normalized_name,
   vertical, catalog_classification, provenance_status, catalog_visible, claimed_shop_id)
SELECT '00000000-0000-4000-8000-0000000000d1', 'manual', 'https://exemplo.invalid/' || v.slug, v.slug, v.status, 'UNIQUE',
       md5(v.slug) || md5(v.slug || 'x'), v.nome, lower(v.nome), 'BARBER',
       'READY_FOR_CATALOG', 'APPROVED', true, v.loja::uuid
FROM (VALUES
  ('verif-pre-publicado', 'PUBLISHED', 'Pre Publicado', '00000000-0000-4000-8000-0000000000b3'),
  ('verif-pre-rascunho',  'CLAIMED',   'Pre Rascunho',  '00000000-0000-4000-8000-0000000000b4'),
  ('verif-pre-oculto',    'PUBLISHED', 'Pre Oculto',    '00000000-0000-4000-8000-0000000000b5')
) AS v(slug, status, nome, loja);

INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active) VALUES
  ('00000000-0000-4000-8000-0000000000b3', 'Plano pre publicado', 7000, 'monthly', true),
  ('00000000-0000-4000-8000-0000000000b4', 'Plano pre rascunho', 7000, 'monthly', true),
  ('00000000-0000-4000-8000-0000000000b5', 'Plano pre oculto', 7000, 'monthly', true);

-- COLISÃO de slug entre os dois ramos: pré-cadastro publicado (ligado à loja b6)
-- e uma loja direta b7 com o MESMO slug. A função tem de falhar fechada (NULL).
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, business_type, claim_status, marketplace_visible) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b6', '00000000-0000-4000-8000-0000000000f1', 'Colisao Pre', 'verif-loja-colisao-pre', 'active', 'barbearia', 'claimed', true),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000b7', '00000000-0000-4000-8000-0000000000f2', 'Colisao Loja', 'verif-colisao', 'active', 'barbearia', 'claimed', true);
INSERT INTO public.pre_registered_businesses
  (import_id, source, source_url, slug, status, identity_classification, record_hash, name, normalized_name,
   vertical, catalog_classification, provenance_status, catalog_visible, claimed_shop_id)
VALUES ('00000000-0000-4000-8000-0000000000d1', 'manual', 'https://exemplo.invalid/verif-colisao', 'verif-colisao',
        'PUBLISHED', 'UNIQUE', md5('verif-colisao') || md5('verif-colisaox'), 'Colisao Pre', 'colisao pre',
        'BARBER', 'READY_FOR_CATALOG', 'APPROVED', true, '00000000-0000-4000-8000-0000000000b6');
INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active) VALUES
  ('00000000-0000-4000-8000-0000000000b6', 'Plano colisao pre', 7000, 'monthly', true),
  ('00000000-0000-4000-8000-0000000000b7', 'Plano colisao loja', 7000, 'monthly', true);

CREATE FUNCTION pg_temp.confere_vitrine(quem text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
  oculta jsonb;
  n int;
BEGIN
  v := public.brizu_vitrine_da_loja('verif-vitrine-publicada');
  IF v IS NULL THEN
    RAISE EXCEPTION 'FALHOU (%): loja publicada sem vitrine', quem;
  END IF;
  IF jsonb_array_length(v->'recompensas') <> 1 OR v->'recompensas'->0->>'nome' <> 'Corte grátis'
     OR v->'recompensas'->0->>'nivel_minimo' <> 'gold' THEN
    RAISE EXCEPTION 'FALHOU (%): recompensas devia ter só a ativa: %', quem, v->'recompensas';
  END IF;
  IF jsonb_array_length(v->'planos') <> 1 OR v->'planos'->0->>'nome' <> 'Clube mensal'
     OR (v->'planos'->0->>'preco_centavos')::int <> 9900 THEN
    RAISE EXCEPTION 'FALHOU (%): planos devia ter só o ativo: %', quem, v->'planos';
  END IF;
  -- só campos de vitrine
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v->'recompensas'->0) k
             WHERE k NOT IN ('nome','descricao','custo_pontos','custo_cashback_centavos','nivel_minimo')) THEN
    RAISE EXCEPTION 'FALHOU (%): campo a mais em recompensa: %', quem, v->'recompensas'->0;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v->'planos'->0) k
             WHERE k NOT IN ('nome','descricao','preco_centavos','ciclo')) THEN
    RAISE EXCEPTION 'FALHOU (%): campo a mais em plano: %', quem, v->'planos'->0;
  END IF;
  -- pacotes: só os 3 ativos, por preço; nomes de serviço só no 100% público
  IF jsonb_array_length(v->'pacotes') <> 3 THEN
    RAISE EXCEPTION 'FALHOU (%): pacotes devia ter só os 3 ativos: %', quem, v->'pacotes';
  END IF;
  IF v->'pacotes'->0->>'nome' <> 'Pacote com oculto' OR v->'pacotes'->0->'servicos' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'FALHOU (%): pacote com serviço oculto revelou a lista: %', quem, v->'pacotes'->0;
  END IF;
  IF v::text LIKE '%Servico secreto%' THEN
    RAISE EXCEPTION 'FALHOU (%): nome de serviço oculto saiu na vitrine', quem;
  END IF;
  IF v->'pacotes'->1->>'nome' <> 'Pacote publico'
     OR v->'pacotes'->1->'servicos' <> '["Barba", "Corte"]'::jsonb
     OR (v->'pacotes'->1->>'sessoes')::int <> 4 OR (v->'pacotes'->1->>'validade_dias')::int <> 90 THEN
    RAISE EXCEPTION 'FALHOU (%): pacote público errado: %', quem, v->'pacotes'->1;
  END IF;
  IF v->'pacotes'->2->>'nome' <> 'Pacote sem validade'
     OR v->'pacotes'->2->'validade_dias' <> 'null'::jsonb
     OR v->'pacotes'->2->'servicos' <> '["Barba"]'::jsonb THEN
    RAISE EXCEPTION 'FALHOU (%): pacote sem validade errado: %', quem, v->'pacotes'->2;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v->'pacotes'->1) k
             WHERE k NOT IN ('nome','descricao','preco_centavos','sessoes','validade_dias','servicos')) THEN
    RAISE EXCEPTION 'FALHOU (%): campo a mais em pacote: %', quem, v->'pacotes'->1;
  END IF;
  oculta := public.brizu_vitrine_da_loja('verif-vitrine-oculta');
  IF oculta IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): loja oculta devolveu vitrine: %', quem, oculta;
  END IF;
  -- ramo do pré-cadastro
  v := public.brizu_vitrine_da_loja('verif-pre-publicado');
  IF v IS NULL OR jsonb_array_length(v->'planos') <> 1
     OR v->'planos'->0->>'nome' <> 'Plano pre publicado' THEN
    RAISE EXCEPTION 'FALHOU (%): pré-cadastro publicado sem a vitrine da loja certa: %', quem, v;
  END IF;
  IF public.brizu_vitrine_da_loja('verif-pre-rascunho') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): pré-cadastro não publicado devolveu vitrine', quem;
  END IF;
  IF public.brizu_vitrine_da_loja('verif-pre-oculto') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): pré-cadastro com loja oculta devolveu vitrine', quem;
  END IF;
  -- o slug da LOJA vinculada a pré-cadastro não abre a vitrine por fora
  IF public.brizu_vitrine_da_loja('verif-loja-pre-rascunho') IS NOT NULL
     OR public.brizu_vitrine_da_loja('verif-loja-pre-oculto') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): slug da loja vinculada abriu vitrine de perfil não publicado', quem;
  END IF;
  -- colisão: as duas linhas existem na projeção e a função não escolhe nenhuma
  SELECT count(*) INTO n FROM dz23_public_projection.barber_catalog_profiles_scoped
  WHERE slug = 'verif-colisao' AND published;
  IF n <> 2 THEN
    RAISE EXCEPTION 'FALHOU (%): cenário de colisão não montado (% perfis)', quem, n;
  END IF;
  IF public.brizu_vitrine_da_loja('verif-colisao') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): slug com dois perfis publicados devolveu vitrine', quem;
  END IF;
  -- perfil esperado: o certo abre, outro perfil não abre
  IF public.brizu_vitrine_da_loja('verif-vitrine-publicada', '00000000-0000-4000-8000-0000000000b1') IS NULL THEN
    RAISE EXCEPTION 'FALHOU (%): perfil certo não abriu a vitrine', quem;
  END IF;
  IF public.brizu_vitrine_da_loja('verif-vitrine-publicada', '00000000-0000-4000-8000-0000000000b3') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): perfil diferente do slug abriu a vitrine', quem;
  END IF;
  IF public.brizu_vitrine_da_loja('verif-nao-existe') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU (%): slug inexistente devolveu vitrine', quem;
  END IF;
  -- tabelas continuam fechadas
  BEGIN
    SELECT count(*) INTO n FROM public.loyalty_rewards
    WHERE shop_id IN ('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000b2');
  EXCEPTION WHEN insufficient_privilege THEN n := 0;
  END;
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU (%): leu loyalty_rewards direto (% linhas)', quem, n; END IF;
  BEGIN
    SELECT count(*) INTO n FROM public.subscription_plans
    WHERE shop_id IN ('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000b2');
  EXCEPTION WHEN insufficient_privilege THEN n := 0;
  END;
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU (%): leu subscription_plans direto (% linhas)', quem, n; END IF;
  BEGIN
    SELECT count(*) INTO n FROM public.service_packages
    WHERE shop_id IN ('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000b2');
  EXCEPTION WHEN insufficient_privilege THEN n := 0;
  END;
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU (%): leu service_packages direto (% linhas)', quem, n; END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere_vitrine(text) TO anon, authenticated;

-- sessão como a da API
SET SESSION AUTHORIZATION authenticator;

-- 1) anon
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT pg_temp.confere_vitrine('anon');

-- 2) usuário logado sem vínculo com a loja
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000f2"}', true);
SELECT pg_temp.confere_vitrine('estranho');

RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
