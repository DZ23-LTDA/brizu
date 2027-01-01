-- Prova do R22 (migração 20261124002350): perfis e cidades do sitemap saem de
-- UMA consulta, public.brizu_sitemap_do_marketplace(_tipos, _maximo_de_perfis, _maximo_de_lugares,
-- _slugs_reservados).
--   1. propriedades: STABLE, SECURITY INVOKER (lê com os direitos de quem
--      chama), search_path fixo, devolve jsonb; só service_role executa (o
--      sitemap chama no servidor); anon, authenticated e PUBLIC não;
--   2. cidades, lidas como service_role: duas grafias de Santa Bárbara d'Oeste
--      somam no mesmo par; a loja fora da vitrine não conta; UF gravada fora do
--      formato (" SP", "São Paulo") não gera par; o tipo de negócio filtra;
--      tipos nulos ou vazios dão lista vazia; a ordem é estável (UF, cidade);
--      a contagem é a mesma que anon vê na visão (a listagem da página);
--   3. perfis: cada slug devolvido tem exatamente UM perfil publicado na visão
--      (com dois a página dá 404), é indexável e está no formato da rota; e
--      nenhum perfil que cumpre a regra fica de fora; o teto devolve no máximo
--      um a mais.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- 1) propriedades e permissões
DO $$
DECLARE v_proc record;
BEGIN
  SELECT p.provolatile, p.prosecdef, p.proconfig, p.prorettype::regtype::text AS ret
    INTO v_proc
    FROM pg_proc p WHERE p.oid = 'public.brizu_sitemap_do_marketplace(text[],integer,integer,text[])'::regprocedure;
  IF v_proc.provolatile <> 's' THEN RAISE EXCEPTION 'a função tem de ser STABLE'; END IF;
  IF v_proc.prosecdef THEN RAISE EXCEPTION 'a função tem de ser SECURITY INVOKER'; END IF;
  IF NOT coalesce(v_proc.proconfig, '{}') @> ARRAY['search_path=pg_catalog'] THEN
    RAISE EXCEPTION 'search_path fixo esperado, veio %', v_proc.proconfig;
  END IF;
  IF v_proc.ret <> 'jsonb' THEN RAISE EXCEPTION 'devia devolver jsonb (um valor só), devolve %', v_proc.ret; END IF;
  IF NOT has_function_privilege('service_role', 'public.brizu_sitemap_do_marketplace(text[],integer,integer,text[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role precisa executar a função (o sitemap chama no servidor)';
  END IF;
  -- grants mínimos: aberta a anon, qualquer um repetiria a consulta inteira
  IF has_function_privilege('anon', 'public.brizu_sitemap_do_marketplace(text[],integer,integer,text[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_sitemap_do_marketplace(text[],integer,integer,text[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon e authenticated não deviam executar a função';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     WHERE p.oid = 'public.brizu_sitemap_do_marketplace(text[],integer,integer,text[])'::regprocedure AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'PUBLIC não pode executar a função';
  END IF;
END $$;

-- 2) cenário das cidades (como postgres, gatilhos desligados só nesta transação)
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000e201', 'dona-r22@teste.invalid');

CREATE FUNCTION pg_temp.loja_pronta(_id uuid, _nome text, _slug text, _cidade text, _uf text,
                                    _vitrine boolean DEFAULT true, _indexavel boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE _svc uuid := gen_random_uuid(); _pro uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, business_type, marketplace_visible,
                            plan_status, bookings_enabled, trial_ends_at, city, state,
                            address, marketplace_premium, seo_indexable)
  VALUES (ARRAY['barbearia'], _id, '00000000-0000-4000-8000-00000000e201', _nome, _slug, 'America/Sao_Paulo', 'barbearia',
          _vitrine, 'active', true, now() + interval '30 days', _cidade, _uf,
          'Rua da Prova, 22', false, _indexavel);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (_svc, _id, 'Corte', 50, 30, true, true);
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (_pro, _id, 'Pro', true);
  INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (_pro, _svc, _id);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (_id, 1, '09:00', '18:00', false);
END $$;

-- Santa Bárbara d'Oeste: duas grafias elegíveis, uma fora da vitrine
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e211', 'R22 Alfa', 'r22-alfa',
                           'Santa Bárbara d''Oeste', 'SP');
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e212', 'R22 Beta', 'r22-beta',
                           'SANTA BARBARA D OESTE', 'sp');
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e213', 'R22 Fora', 'r22-fora',
                           'Santa Bárbara d''Oeste', 'SP', false);
-- UF fora do formato: a página de UF não acharia a loja
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e214', 'R22 Espaco', 'r22-espaco',
                           'Registro R22', ' SP');
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e215', 'R22 Extenso', 'r22-extenso',
                           'Registro R22', 'São Paulo');
-- outra UF, outra cidade
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e216', 'R22 Gama', 'r22-gama',
                           'Água Boa R22', 'MT');
-- perfis do catálogo (a loja reivindicada na vitrine vira perfil publicado):
-- um único e indexável; um com o MESMO slug de um pré-cadastro publicado (a
-- página dá 404); um publicado mas não indexável
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e221', 'R22 Unico', 'r22-unico',
                           'Água Boa R22', 'MT', true, true);
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e222', 'R22 Duplo', 'r22-duplo',
                           'Água Boa R22', 'MT', true, true);
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e223', 'R22 Escondido', 'r22-escondido',
                           'Água Boa R22', 'MT', true, false);
-- mais dois únicos e indexáveis (outra cidade), para provar o teto
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e224', 'R22 Unico Dois', 'r22-unico-dois',
                           'Teto R22', 'MT', true, true);
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e225', 'R22 Unico Tres', 'r22-unico-tres',
                           'Teto R22', 'MT', true, true);
-- UF com loja elegível mas sem cidade: a página da UF a lista, a da cidade não
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e226', 'R22 Sem Cidade', 'r22-sem-cidade',
                           NULL, 'PI');
-- loja de nome vazio nunca chega à vitrine: a prontidão (shop_ready_for_bookings)
-- exige nome com 2+ caracteres e slug válido; a visão só traz loja pronta
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e241', '', 'r22-vazia', 'Vazia R22', 'MT');
INSERT INTO public.pre_registered_businesses (
  id, import_id, source, source_url, slug, identity_classification, record_hash, name,
  normalized_name, vertical, status, catalog_visible, catalog_classification,
  provenance_status, seo_indexable)
VALUES ('00000000-0000-4000-8000-00000000e231', '00000000-0000-4000-8000-00000000e232', 'prova-r22',
        'https://prova.invalid/r22', 'r22-duplo', 'UNIQUE', repeat('a', 64), 'R22 Duplo Pre',
        -- não indexável: mesmo assim a página dá 404 para o slug (dois publicados)
        'r22 duplo pre', 'BARBER', 'PUBLISHED', true, 'READY_FOR_CATALOG', 'APPROVED', false);
SET LOCAL session_replication_role = origin;

-- o que a página lista, lido como anon (para comparar com a função)
SET LOCAL ROLE anon;
SELECT set_config('r22.lojas_vistas_por_anon', (
  SELECT count(*)::text FROM public.marketplace_shops
   WHERE business_type IN ('barbearia') AND slug IS NOT NULL AND name IS NOT NULL
     AND state ILIKE 'sp' AND city_slug = 'santa-barbara-d-oeste'
), true);
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE v jsonb; v_lugares jsonb; v_sb jsonb; v_reg int; v_mt jsonb; v_lista int; v_pares text;
BEGIN
  v := public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 45000, 9000, NULL);
  IF jsonb_typeof(v) <> 'object' OR NOT (v ? 'perfis' AND v ? 'lugares')
     OR (SELECT count(*) FROM jsonb_object_keys(v)) <> 2 THEN
    RAISE EXCEPTION 'devia ser {perfis, lugares}, veio %', left(v::text, 200);
  END IF;
  v_lugares := v->'lugares';

  SELECT e INTO v_sb FROM jsonb_array_elements(v_lugares) e
   WHERE e->>'uf' = 'sp' AND e->>'cidade' = 'santa-barbara-d-oeste';
  IF (v_sb->>'lojas')::int IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Santa Bárbara devia somar as 2 grafias elegíveis (sem a fora da vitrine): %', v_sb;
  END IF;
  IF (v_sb->>'lojas')::int <> current_setting('r22.lojas_vistas_por_anon')::int THEN
    RAISE EXCEPTION 'a contagem do sitemap diverge do que anon vê na listagem da página';
  END IF;
  IF v_sb->>'atualizado' IS NULL THEN RAISE EXCEPTION 'par sem data de atualização: %', v_sb; END IF;

  SELECT count(*) INTO v_reg FROM jsonb_array_elements(v_lugares) e WHERE e->>'cidade' = 'registro-r22';
  IF v_reg <> 0 THEN RAISE EXCEPTION 'UF fora do formato não pode gerar par (veio % pares)', v_reg; END IF;

  SELECT e INTO v_mt FROM jsonb_array_elements(v_lugares) e WHERE e->>'cidade' = 'agua-boa-r22';
  -- Gama, Unico, Duplo e Escondido: as quatro estão na vitrine de Água Boa
  IF v_mt->>'uf' IS DISTINCT FROM 'mt' OR (v_mt->>'lojas')::int IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'par de MT errado: %', v_mt;
  END IF;

  -- UF sem cidade válida: o par vem com cidade nula e conta para a UF
  IF NOT v_lugares @> '[{"uf": "pi", "cidade": null}]'::jsonb THEN
    RAISE EXCEPTION 'a UF com loja sem cidade devia vir (cidade nula): %', v_lugares;
  END IF;
  -- loja de nome vazio não chega à vitrine nem conta (a página não a lista)
  IF EXISTS (SELECT 1 FROM public.marketplace_shops WHERE slug = 'r22-vazia') THEN
    RAISE EXCEPTION 'loja de nome vazio não devia estar na vitrine';
  END IF;
  IF v_lugares @> '[{"cidade": "vazia-r22"}]'::jsonb THEN
    RAISE EXCEPTION 'cidade só com lojas de nome vazio não pode vir';
  END IF;

  -- ordem estável (UF, cidade)
  SELECT string_agg(e->>'uf' || '/' || coalesce(e->>'cidade', ''), ',' ORDER BY n) INTO v_pares
    FROM jsonb_array_elements(v_lugares) WITH ORDINALITY AS t(e, n);
  IF v_pares IS DISTINCT FROM (
    SELECT string_agg(e->>'uf' || '/' || coalesce(e->>'cidade', ''), ','
                      ORDER BY e->>'uf', e->>'cidade' NULLS FIRST)
      FROM jsonb_array_elements(v_lugares) e
  ) THEN
    RAISE EXCEPTION 'lista fora da ordem (UF, cidade): %', v_pares;
  END IF;

  -- o tipo de negócio filtra; tipos nulos ou vazios não trazem cidade
  SELECT jsonb_array_length(public.brizu_sitemap_do_marketplace(ARRAY['salao_inexistente'], 10, 10, NULL)->'lugares')
    INTO v_lista;
  IF v_lista <> 0 THEN RAISE EXCEPTION 'tipo de negócio sem lojas devia dar lista vazia (%)', v_lista; END IF;
  IF public.brizu_sitemap_do_marketplace(NULL, 10, 10, NULL)->'lugares' IS DISTINCT FROM '[]'::jsonb
     OR public.brizu_sitemap_do_marketplace(ARRAY[]::text[], 10, 10, NULL)->'lugares' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'tipos nulos ou vazios deviam dar lista vazia';
  END IF;
END $$;

-- 3) perfis: a regra da página, conferida contra a visão de forma independente
DO $$
DECLARE v_perfis jsonb; v_ruim text; v_esperados int; v_um jsonb;
BEGIN
  v_perfis := public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 45000, 9000, NULL)->'perfis';

  -- o cenário: só o único e indexável entra
  IF NOT v_perfis @> '[{"slug": "r22-unico"}]'::jsonb THEN
    RAISE EXCEPTION 'o perfil único e indexável devia entrar';
  END IF;
  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped
       WHERE published = true AND slug = 'r22-duplo') <> 2 THEN
    RAISE EXCEPTION 'cenário fraco: r22-duplo devia ter 2 perfis publicados';
  END IF;
  IF v_perfis @> '[{"slug": "r22-duplo"}]'::jsonb THEN
    RAISE EXCEPTION 'slug com dois perfis publicados não pode ir ao sitemap (a página dá 404)';
  END IF;
  IF v_perfis @> '[{"slug": "r22-escondido"}]'::jsonb THEN
    RAISE EXCEPTION 'perfil não indexável não pode ir ao sitemap';
  END IF;

  -- cada slug devolvido: um só perfil publicado, indexável, no formato da rota
  SELECT e->>'slug' INTO v_ruim
    FROM jsonb_array_elements(v_perfis) e
   WHERE (SELECT count(*) FROM public.barber_catalog_profiles_scoped p
           WHERE p.published = true AND p.slug = e->>'slug') <> 1
      OR NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped p
                      WHERE p.published = true AND p.seo_indexable = true AND p.slug = e->>'slug')
      OR NOT (e->>'slug') ~ '^[a-z0-9-]{1,160}$'
   LIMIT 1;
  IF v_ruim IS NOT NULL THEN RAISE EXCEPTION 'perfil publicado sem página certa: %', v_ruim; END IF;

  -- e nenhum que cumpre a regra fica de fora
  SELECT count(*) INTO v_esperados
    FROM public.barber_catalog_profiles_scoped p
   WHERE p.published = true AND p.seo_indexable = true AND p.slug ~ '^[a-z0-9-]{1,160}$'
     AND (SELECT count(*) FROM public.barber_catalog_profiles_scoped q
           WHERE q.published = true AND q.slug = p.slug) = 1;
  IF v_esperados <> jsonb_array_length(v_perfis) THEN
    RAISE EXCEPTION 'perfis: esperados %, vieram %', v_esperados, jsonb_array_length(v_perfis);
  END IF;

  -- teto: no máximo _maximo_de_perfis + 1 (a linha a mais avisa o app)
  IF v_esperados < 3 THEN RAISE EXCEPTION 'cenário fraco: menos de 3 perfis para provar o teto'; END IF;
  IF jsonb_array_length(public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 1, 9000, NULL)->'perfis') <> 2 THEN
    RAISE EXCEPTION 'o teto 1 devia devolver exatamente 2 perfis (um a mais avisa o app)';
  END IF;
  IF jsonb_array_length(public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], -5, 9000, NULL)->'perfis') <> 1
     OR jsonb_array_length(public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], NULL, 9000, NULL)->'perfis') <> 1 THEN
    RAISE EXCEPTION 'teto negativo ou nulo vale 0 (devolve só a linha de aviso)';
  END IF;
  -- reservado sai ANTES do teto (não ocupa a vaga de um perfil com página): a
  -- loja antiga com nome reservado só existe em dado legado (as restrições de
  -- slug recusam hoje), então a prova reserva um slug do cenário
  IF (SELECT count(*) FROM jsonb_array_elements(
        public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 1, 9000, ARRAY['r22-unico'])->'perfis') e
       WHERE e->>'slug' <> 'r22-unico') <> 2 THEN
    RAISE EXCEPTION 'o reservado devia sair antes do teto (2 perfis não reservados no teto 1)';
  END IF;
  IF public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 45000, 9000, ARRAY['r22-unico'])->'perfis'
       @> '[{"slug": "r22-unico"}]'::jsonb THEN
    RAISE EXCEPTION 'slug reservado não pode ir ao sitemap';
  END IF;

  -- o mesmo teto nas cidades (o JSON para um par depois do teto)
  IF jsonb_array_length(public.brizu_sitemap_do_marketplace(ARRAY['barbearia'], 45000, 1, NULL)->'lugares') <> 2 THEN
    RAISE EXCEPTION 'o teto 1 de cidades devia devolver exatamente 2 pares';
  END IF;
  PERFORM set_config('r22.perfis_do_servidor', v_perfis::text, true);

  -- cada item tem exatamente slug e atualizado
  SELECT e INTO v_um FROM jsonb_array_elements(v_perfis) e
   WHERE (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(e) k) <> 'atualizado,slug'
   LIMIT 1;
  IF v_um IS NOT NULL THEN RAISE EXCEPTION 'perfil fora do contrato: %', v_um; END IF;
END $$;
RESET ROLE;

-- 4) anon (o visitante e o buscador) vê os mesmos perfis que o servidor: a
-- regra aplicada à visão lida como anon dá a mesma lista
SET LOCAL ROLE anon;
DO $$
DECLARE v_anon jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(p.slug ORDER BY p.slug), '[]'::jsonb) INTO v_anon
    FROM public.barber_catalog_profiles_scoped p
   WHERE p.published = true AND p.seo_indexable = true AND p.slug ~ '^[a-z0-9-]{1,160}$'
     AND (SELECT count(*) FROM public.barber_catalog_profiles_scoped q
           WHERE q.published = true AND q.slug = p.slug) = 1;
  IF v_anon IS DISTINCT FROM (
    SELECT coalesce(jsonb_agg(e->>'slug' ORDER BY e->>'slug'), '[]'::jsonb)
      FROM jsonb_array_elements(current_setting('r22.perfis_do_servidor')::jsonb) e
  ) THEN
    RAISE EXCEPTION 'anon vê perfis diferentes do servidor: %', v_anon;
  END IF;
  IF NOT v_anon @> '["r22-unico"]'::jsonb THEN RAISE EXCEPTION 'cenário fraco: anon não viu r22-unico'; END IF;
END $$;
RESET ROLE;

SELECT 'OK marketplace-sitemap-num-retrato' AS resultado;
ROLLBACK;
