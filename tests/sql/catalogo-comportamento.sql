-- Comportamento do catálogo público de pré-cadastros no banco EM VIGOR
-- (correção 11, item 3: substitui conferências de texto do schema em
-- tests/integration/barber-catalog-contract.test.ts). Tudo com dados PRÓPRIOS,
-- criados nesta transação: a visão dz23_public_projection.barber_catalog_profiles,
-- a busca search_barber_catalog (como anon), a reivindicação
-- redeem_pre_registration_claim e a SEGURANÇA de pre_registration_claim_requests
-- (cada um lê e cria o seu; ninguém lê, cria, muda nem apaga o de outro; o
-- super admin gerencia todos), com o privilégio de produção.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_u1 uuid;
  v_u2 uuid;
  v_import uuid;
  v_slug_ocupado text;
  v_n integer := 0;
  -- pré-cadastro: nome, slug, visível, posse verificada, mídia
  r record;
  v_id uuid;
BEGIN
  -- dois usuários comuns (não super admin)
  SELECT u.id INTO v_u1 FROM auth.users u WHERE NOT public.is_super_admin(u.id) ORDER BY u.created_at LIMIT 1;
  SELECT u.id INTO v_u2 FROM auth.users u WHERE NOT public.is_super_admin(u.id) AND u.id <> v_u1
   ORDER BY u.created_at LIMIT 1;
  IF v_u1 IS NULL OR v_u2 IS NULL THEN
    RAISE EXCEPTION 'pré-condição: são precisos dois usuários comuns no banco local';
  END IF;
  -- um slug que já é de uma loja (para o conflito de slug)
  SELECT s.slug INTO v_slug_ocupado FROM public.shops s WHERE s.slug IS NOT NULL LIMIT 1;
  IF v_slug_ocupado IS NULL THEN
    RAISE EXCEPTION 'pré-condição: é precisa uma loja com slug no banco local';
  END IF;

  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_u1, 'teste-catalogo.csv', 'BARBER', 'manual') RETURNING id INTO v_import;

  FOR r IN SELECT * FROM (VALUES
    -- chave,        nome,                          slug,                         visível, verificado, status,    mídia
    ('visivel',    'Teste Catalogo Visivel',       'teste-catalogo-visivel-com-slug-bem-comprido-acima-de-51-zz',  true,  true,  'INVITED',
     '[{"storage_path":"catalog-media/x/appbarber-capa.jpg","storage_status":"READY","license_status":"APPROVED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND"},
       {"storage_path":"catalog-media/x/marca.jpg","storage_status":"READY","license_status":"APPROVED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND","detected_brand":"AppBarber"},
       {"storage_path":"catalog-media/x/nao-pronta.jpg","storage_status":"PENDING","license_status":"APPROVED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND"},
       {"storage_path":"catalog-media/x/sem-licenca.jpg","storage_status":"READY","license_status":"REJECTED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND"},
       {"storage_path":"catalog-media/x/marca-reprovada.jpg","storage_status":"READY","license_status":"APPROVED","brand_review_status":"REJECTED"},
       {"storage_path":"catalog-media/x/capa-boa.jpg","storage_status":"READY","license_status":"APPROVED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND"}]'),
    ('oculto',     'Teste Catalogo Oculto',        'teste-catalogo-oculto-zz',   false, true,  'INVITED', '[]'),
    ('so_marca',   'Teste Catalogo So Marca',      'teste-catalogo-so-marca-zz', true,  true,  'INVITED',
     '[{"storage_path":"catalog-media/x/AppBarber-logo.png","storage_status":"READY","license_status":"APPROVED","brand_review_status":"APPROVED_NO_THIRD_PARTY_BRAND"}]'),
    ('conflito',   'Teste Catalogo Conflito',      v_slug_ocupado,               true,  true,  'INVITED', '[]'),
    ('sem_posse',  'Teste Catalogo Sem Posse',     'teste-catalogo-sem-posse-zz', true, false, 'INVITED', '[]')
  ) AS t(chave, nome, slug, visivel, verificado, status, midia)
  LOOP
    v_n := v_n + 1;
    INSERT INTO public.pre_registered_businesses (
      import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, city, state, services, professionals, media,
      catalog_classification, provenance_status, catalog_visible, vertical, ownership_verified_at
    ) VALUES (
      v_import, 'teste', 'https://teste.invalid/catalogo/' || r.chave, r.slug, r.status, 'READY', 'UNIQUE',
      encode(sha256(convert_to('teste-catalogo-' || r.chave, 'UTF8')), 'hex'), r.nome, lower(r.nome),
      'Cidade Teste Zeta', 'ZZ',
      '[{"nome":"Corte Degrade Teste","valor_centavos":4550,"duracao_min":40},{"nome":"corte degrade teste"},{"nome":"Barba Teste"}]',
      '[{"nome":"Fulano Teste"},{"nome":"fulano teste"}]',
      r.midia::jsonb, 'READY_FOR_CATALOG', 'APPROVED', r.visivel, 'BARBER',
      CASE WHEN r.verificado THEN now() END
    ) RETURNING id INTO v_id;
    PERFORM set_config('brizu_teste.pre_' || r.chave, v_id::text, true);
  END LOOP;

  PERFORM set_config('brizu_teste.u1', v_u1::text, true);
  PERFORM set_config('brizu_teste.import', v_import::text, true);
  PERFORM set_config('brizu_teste.u2', v_u2::text, true);
  PERFORM set_config('brizu_teste.slug_ocupado', v_slug_ocupado, true);
END $$;

-- ===== a visão pública do catálogo (como postgres) =====
DO $$
DECLARE r record;
BEGIN
  -- visível e aprovado aparece; não reivindicado, sem telefone e sem agendamento
  SELECT * INTO r FROM dz23_public_projection.barber_catalog_profiles
   WHERE pre_registration_id = current_setting('brizu_teste.pre_visivel')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'pré-cadastro visível e aprovado não aparece no catálogo'; END IF;
  IF r.claim_state IS DISTINCT FROM 'UNCLAIMED' OR r.booking_enabled OR r.phone IS NOT NULL OR r.shop_id IS NOT NULL THEN
    RAISE EXCEPTION 'perfil não reivindicado deveria ser UNCLAIMED, sem telefone e sem agendamento: % % %',
      r.claim_state, r.booking_enabled, r.phone;
  END IF;
  -- G4 (20261124002200): o perfil NÃO reivindicado mostra só nome, endereço
  -- comercial e ramo. Mesmo com mídia elegível (a capa boa), não há capa; nem
  -- descrição, serviços, horários, profissionais (nomes), pagamento,
  -- comodidades, redes ou coordenadas.
  IF r.image_path IS NOT NULL OR r.description IS NOT NULL
     OR r.services <> '[]'::jsonb OR r.opening_hours <> '{}'::jsonb
     OR r.professionals <> '[]'::jsonb OR r.payment_methods <> '[]'::jsonb
     OR r.amenities <> '[]'::jsonb OR r.social_links <> '[]'::jsonb
     OR r.latitude IS NOT NULL OR r.longitude IS NOT NULL THEN
    RAISE EXCEPTION 'perfil não reivindicado expôs dado além de nome, endereço e ramo: %', row_to_json(r);
  END IF;
  IF r.name IS DISTINCT FROM 'Teste Catalogo Visivel' OR r.city IS DISTINCT FROM 'Cidade Teste Zeta'
     OR r.state IS DISTINCT FROM 'ZZ' OR r.ramos IS DISTINCT FROM ARRAY['barbearia'] THEN
    RAISE EXCEPTION 'perfil não reivindicado perdeu nome, cidade, UF ou ramo: %', row_to_json(r);
  END IF;
  -- só mídia de terceiros: sem capa
  SELECT * INTO r FROM dz23_public_projection.barber_catalog_profiles
   WHERE pre_registration_id = current_setting('brizu_teste.pre_so_marca')::uuid;
  -- o perfil continua publicado (sem capa), não some do catálogo
  IF NOT FOUND THEN
    RAISE EXCEPTION 'perfil elegível só com mídia de terceiros sumiu do catálogo';
  END IF;
  IF r.image_path IS NOT NULL THEN
    RAISE EXCEPTION 'mídia só de terceiros (AppBarber) virou capa: %', r.image_path;
  END IF;
  -- fora do catálogo: não aparece
  IF EXISTS (SELECT 1 FROM dz23_public_projection.barber_catalog_profiles
              WHERE pre_registration_id = current_setting('brizu_teste.pre_oculto')::uuid) THEN
    RAISE EXCEPTION 'pré-cadastro com catalog_visible = false apareceu no catálogo';
  END IF;
  -- o banco não deixa um não aprovado ou não pronto ficar visível
  DECLARE v_restricao text;
  BEGIN
    UPDATE public.pre_registered_businesses SET catalog_classification = 'NEEDS_REVIEW'
     WHERE id = current_setting('brizu_teste.pre_visivel')::uuid;
    RAISE EXCEPTION 'pré-cadastro não pronto ficou visível no catálogo';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    IF v_restricao IS DISTINCT FROM 'pre_registered_businesses_catalog_visibility_check' THEN
      RAISE EXCEPTION 'não pronto barrado por % e não pela regra de visibilidade', v_restricao;
    END IF;
  END;
  BEGIN
    UPDATE public.pre_registered_businesses SET provenance_status = 'PENDING_REVIEW'
     WHERE id = current_setting('brizu_teste.pre_visivel')::uuid;
    RAISE EXCEPTION 'pré-cadastro sem procedência aprovada ficou visível no catálogo';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- o banco nem deixa um suspenso ficar visível
  BEGIN
    UPDATE public.pre_registered_businesses SET status = 'SUSPENDED'
     WHERE id = current_setting('brizu_teste.pre_visivel')::uuid;
    RAISE EXCEPTION 'pré-cadastro suspenso ficou visível no catálogo';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- ===== a busca, como visitante (anon) =====
DO $$
BEGIN
  IF NOT has_function_privilege('anon', 'public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer,date,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'o visitante (anon) deveria poder buscar no catálogo';
  END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_visivel text := current_setting('brizu_teste.pre_visivel');
  v_r jsonb;
  ids text[];
  v_p1 text;
  v_p2 text;
BEGIN
  -- texto livre acha pelo nome; o oculto nunca vem
  v_r := public.search_barber_catalog('Catalogo Visivel', 'zz', 'cidade teste zeta', NULL, NULL, NULL, 0, 24);
  IF jsonb_typeof(v_r->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(v_r->'items') = 0 THEN
    RAISE EXCEPTION 'a busca positiva não devolveu itens: %', v_r;
  END IF;
  SELECT coalesce(array_agg(i->>'pre_registration_id'), '{}') INTO ids FROM jsonb_array_elements(v_r->'items') i;
  IF (v_visivel = ANY (ids)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'a busca por texto, estado e cidade não achou o perfil: %', v_r;
  END IF;
  IF (current_setting('brizu_teste.pre_oculto') = ANY (ids)) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a busca devolveu um perfil fora do catálogo';
  END IF;
  -- G4: o item do perfil não reivindicado na resposta da busca (lida como anon)
  -- também só traz nome, endereço comercial e ramo
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i
              WHERE i->>'pre_registration_id' = v_visivel
                AND (i->>'image_path' IS NOT NULL OR i->>'description' IS NOT NULL
                     OR i->'services' <> '[]'::jsonb OR i->'professionals' <> '[]'::jsonb
                     OR i->'opening_hours' <> '{}'::jsonb OR i->'social_links' <> '[]'::jsonb
                     OR i->>'latitude' IS NOT NULL OR i->>'longitude' IS NOT NULL)) THEN
    RAISE EXCEPTION 'a busca expôs dado do perfil não reivindicado além de nome, endereço e ramo: %', v_r;
  END IF;
  -- G4: o serviço importado não aparece, então a busca pelo serviço não acha o
  -- perfil não reivindicado
  v_r := public.search_barber_catalog('Degrade', NULL, NULL, NULL, NULL, NULL, 0, 48);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'a busca pelo serviço achou o perfil não reivindicado (serviço exposto): %', v_r;
  END IF;
  -- controle: sem o filtro, a mesma busca acha o perfil (senão as recusas abaixo nada provam)
  v_r := public.search_barber_catalog('Catalogo Visivel', NULL, NULL, NULL, NULL, NULL, 0, 48);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'controle: a busca só por texto deveria achar o perfil: %', v_r;
  END IF;
  -- texto que não casa: não vem (mesmo estado do perfil)
  v_r := public.search_barber_catalog('Palavrainexistentexyz', 'ZZ', NULL, NULL, NULL, NULL, 0, 48);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'o filtro de texto não foi aplicado';
  END IF;
  -- filtro que não casa: não vem
  v_r := public.search_barber_catalog('Catalogo Visivel', 'YY', NULL, NULL, NULL, NULL, 0, 24);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'o filtro de estado não foi aplicado';
  END IF;
  v_r := public.search_barber_catalog('Catalogo Visivel', NULL, NULL, NULL, 'Servico Que Nao Existe', NULL, 0, 24);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'o filtro de serviço não foi aplicado';
  END IF;
  -- só com agendamento: um perfil que agenda VEM (controle positivo)...
  SELECT p.profile_id::text, p.name INTO v_p1, v_p2
    FROM public.barber_catalog_profiles_scoped p WHERE p.booking_enabled ORDER BY p.name LIMIT 1;
  IF v_p1 IS NULL THEN
    RAISE EXCEPTION 'pré-condição: nenhum perfil com agendamento no catálogo do banco local';
  END IF;
  v_r := public.search_barber_catalog(v_p2, NULL, NULL, NULL, NULL, true, 0, 48);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'profile_id' = v_p1)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'booking_enabled')::boolean IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'o filtro "com agendamento" deveria trazer o perfil que agenda (e só os que agendam): %', v_r;
  END IF;
  -- ... e o não reivindicado não vem
  v_r := public.search_barber_catalog('Catalogo Visivel', 'ZZ', NULL, NULL, NULL, true, 0, 24);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE i->>'pre_registration_id' = v_visivel) THEN
    RAISE EXCEPTION 'o filtro "com agendamento" trouxe perfil sem agendamento';
  END IF;
  -- página: tamanho limitado a 48 (e no mínimo 1), página negativa vira 0
  v_r := public.search_barber_catalog(NULL, NULL, NULL, NULL, NULL, NULL, -5, 1000);
  IF (v_r->>'page')::integer IS DISTINCT FROM 0 OR (v_r->>'page_size')::integer IS DISTINCT FROM 48
     OR jsonb_array_length(v_r->'items') > 48 THEN
    RAISE EXCEPTION 'a paginação deveria limitar a 48 e começar em 0: page=% size=%', v_r->'page', v_r->'page_size';
  END IF;
  v_r := public.search_barber_catalog(NULL, NULL, NULL, NULL, NULL, NULL, 0, 0);
  IF (v_r->>'page_size')::integer IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'tamanho de página 0 deveria virar 1: %', v_r->'page_size';
  END IF;
  -- a página respeita o deslocamento: há 2 perfis próprios; cada página de 1 traz um, e outro
  v_p1 := public.search_barber_catalog('Teste Catalogo', 'ZZ', NULL, NULL, NULL, NULL, 0, 1)->'items'->0->>'profile_id';
  v_p2 := public.search_barber_catalog('Teste Catalogo', 'ZZ', NULL, NULL, NULL, NULL, 1, 1)->'items'->0->>'profile_id';
  IF v_p1 IS NULL OR v_p2 IS NULL OR v_p1 = v_p2 THEN
    RAISE EXCEPTION 'as páginas 1 e 2 deveriam trazer perfis diferentes: % / %', v_p1, v_p2;
  END IF;
  -- anon não lê as tabelas por trás
  IF has_table_privilege('anon', 'public.pre_registered_businesses', 'SELECT') THEN
    RAISE EXCEPTION 'anon pode ler a tabela de pré-cadastros';
  END IF;
END $$;
RESET ROLE;

-- ===== pedidos de reivindicação: cada um só vê e cria o seu (RLS) =====
DO $$
BEGIN
  -- Este roteiro roda como postgres e emula o usuário com SET ROLE + claims
  -- (não com a sessão authenticator do PostgREST). Isso só é fiel se NADA no
  -- caminho dos pedidos depender de session_user: políticas, gatilhos e as
  -- funções que as políticas chamam. Se passar a depender, esta guarda falha
  -- e a prova precisa rodar como authenticator (ver scripts/test-db-local.mjs).
  IF EXISTS (SELECT 1 FROM pg_policy
              WHERE polrelid = 'public.pre_registration_claim_requests'::regclass
                AND (coalesce(pg_get_expr(polqual, polrelid), '') ILIKE '%session_user%'
                  OR coalesce(pg_get_expr(polwithcheck, polrelid), '') ILIKE '%session_user%'))
     OR EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
                 WHERE t.tgrelid = 'public.pre_registration_claim_requests'::regclass
                   AND NOT t.tgisinternal AND f.prosrc ILIKE '%session_user%')
     -- is_super_admin -> has_role libera session_user = postgres, mas quando o
     -- usuário consultado é o PRÓPRIO logado o resultado é igual nas duas
     -- sessões; por isso toda chamada nas políticas tem de ser com auth.uid()
     OR EXISTS (SELECT 1 FROM pg_policy
                 WHERE polrelid = 'public.pre_registration_claim_requests'::regclass
                   AND regexp_replace(coalesce(pg_get_expr(polqual, polrelid), '') || ' '
                                      || coalesce(pg_get_expr(polwithcheck, polrelid), ''),
                                      -- (o pg_get_expr omite "auth." conforme o search_path)
                                      'is_super_admin\((auth\.)?uid\(\)\)', '', 'g') ILIKE '%is_super_admin%')
     OR EXISTS (SELECT 1 FROM pg_proc f
                 WHERE f.oid = 'public.is_super_admin(uuid)'::regprocedure AND f.prosrc ILIKE '%session_user%') THEN
    RAISE EXCEPTION 'o caminho dos pedidos passou a depender de session_user: rode esta prova como authenticator';
  END IF;
  -- anon: nenhum privilégio de DML (a lista separada por vírgula vale como "qualquer um")
  IF has_table_privilege('anon', 'public.pre_registration_claim_requests', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'anon não pode ler, criar, mudar nem apagar pedidos de reivindicação';
  END IF;
  -- TRUNCATE ignora a RLS: nenhum usuário logado pode ter
  IF has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'TRUNCATE') THEN
    RAISE EXCEPTION 'authenticated não pode ter TRUNCATE nos pedidos (passaria por cima da RLS)';
  END IF;
  -- authenticated tem GRANT: a fronteira entre usuários é a RLS, não a falta de GRANT
  IF NOT (has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'SELECT')
      AND has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'INSERT')) THEN
    RAISE EXCEPTION 'pré-condição: authenticated deveria ter GRANT na tabela de pedidos (a RLS decide)';
  END IF;
  INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, message)
  VALUES (current_setting('brizu_teste.pre_visivel')::uuid, current_setting('brizu_teste.u1')::uuid, 'pedido u1'),
         (current_setting('brizu_teste.pre_visivel')::uuid, current_setting('brizu_teste.u2')::uuid, 'pedido u2');
END $$;
-- As políticas desta tabela chamam public.is_super_admin. Desde a migração
-- 20261124001690 (ff857e4) authenticated pode executá-la: a matriz abaixo roda
-- com o privilégio de PRODUÇÃO, sem nenhuma concessão extra. Se o EXECUTE sumir,
-- todo acesso direto do usuário volta a falhar fechado — e esta guarda reprova.
DO $$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.is_super_admin(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated perdeu EXECUTE em is_super_admin: as políticas dos pedidos falham fechado (migração 001690)';
  END IF;
  IF has_function_privilege('anon', 'public.is_super_admin(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode executar is_super_admin';
  END IF;
END $$;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.u1'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msgs text[]; v_msg text; v_n integer;
BEGIN
  -- lê SÓ o próprio pedido
  SELECT array_agg(message ORDER BY message) INTO v_msgs FROM public.pre_registration_claim_requests
   WHERE pre_registration_id = current_setting('brizu_teste.pre_visivel')::uuid;
  IF v_msgs IS DISTINCT FROM ARRAY['pedido u1'] THEN
    RAISE EXCEPTION 'o usuário deveria ver só o próprio pedido: %', v_msgs;
  END IF;
  -- cria o próprio
  INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, message)
  VALUES (current_setting('brizu_teste.pre_so_marca')::uuid, current_setting('brizu_teste.u1')::uuid, 'meu');
  -- não cria em nome de outro: a recusa é da RLS
  BEGIN
    INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, message)
    VALUES (current_setting('brizu_teste.pre_so_marca')::uuid, current_setting('brizu_teste.u2')::uuid, 'falso');
    RAISE EXCEPTION 'o usuário criou pedido em nome de outro';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg NOT LIKE 'new row violates row-level security policy%' THEN
      RAISE EXCEPTION 'criar em nome de outro foi recusado por outro motivo (não a RLS): %', v_msg;
    END IF;
  END;
  -- não muda nem apaga o pedido do outro: a RLS o esconde (0 linhas)
  UPDATE public.pre_registration_claim_requests SET status = 'CANCELLED'
   WHERE requester_id = current_setting('brizu_teste.u2')::uuid;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION 'o usuário alterou % pedido(s) de outra pessoa', v_n; END IF;
  DELETE FROM public.pre_registration_claim_requests WHERE requester_id = current_setting('brizu_teste.u2')::uuid;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION 'o usuário apagou % pedido(s) de outra pessoa', v_n; END IF;
END $$;
RESET ROLE;
-- (c) o SUPER ADMIN da plataforma vê e gerencia os pedidos de todos: u2 vira
-- super_admin só nesta transação (desfeita) e muda o pedido de u1
DO $$
BEGIN
  INSERT INTO public.user_roles (user_id, role)
  VALUES (current_setting('brizu_teste.u2')::uuid, 'super_admin')
  ON CONFLICT (user_id, role) DO NOTHING;
END $$;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.u2'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msgs text[]; v_n integer;
BEGIN
  SELECT array_agg(message ORDER BY message) INTO v_msgs FROM public.pre_registration_claim_requests
   WHERE pre_registration_id = current_setting('brizu_teste.pre_visivel')::uuid;
  IF v_msgs IS DISTINCT FROM ARRAY['pedido u1', 'pedido u2'] THEN
    RAISE EXCEPTION 'o super admin deveria ver os pedidos de todos: %', v_msgs;
  END IF;
  UPDATE public.pre_registration_claim_requests SET status = 'IN_REVIEW'
   WHERE requester_id = current_setting('brizu_teste.u1')::uuid
     AND pre_registration_id = current_setting('brizu_teste.pre_visivel')::uuid;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'o super admin deveria poder revisar o pedido de outro (alterou %)', v_n; END IF;
  -- cria em nome de outro (registro feito pela equipe) e apaga um pedido alheio
  INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, message)
  VALUES (current_setting('brizu_teste.pre_conflito')::uuid, current_setting('brizu_teste.u1')::uuid, 'pela equipe');
  DELETE FROM public.pre_registration_claim_requests
   WHERE requester_id = current_setting('brizu_teste.u1')::uuid AND message = 'pela equipe';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'o super admin deveria poder apagar o pedido de outro (apagou %)', v_n; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  -- volta o pedido de u1 a PENDING e tira o papel (o resto do roteiro espera isso)
  UPDATE public.pre_registration_claim_requests SET status = 'PENDING'
   WHERE requester_id = current_setting('brizu_teste.u1')::uuid
     AND pre_registration_id = current_setting('brizu_teste.pre_visivel')::uuid;
  DELETE FROM public.user_roles
   WHERE user_id = current_setting('brizu_teste.u2')::uuid AND role = 'super_admin';
END $$;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.pre_registration_claim_requests
       WHERE requester_id = current_setting('brizu_teste.u2')::uuid AND status = 'PENDING') <> 1 THEN
    RAISE EXCEPTION 'o pedido da outra pessoa foi alterado ou apagado';
  END IF;
  -- reivindicar é só do servidor
  IF has_function_privilege('anon', 'public.redeem_pre_registration_claim(text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.redeem_pre_registration_claim(text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'redeem_pre_registration_claim não pode ser executável por anon/authenticated';
  END IF;
END $$;

-- ===== reivindicar (como o servidor, sem claims de usuário) =====
SELECT set_config('request.jwt.claims', '', true);
DO $$
DECLARE
  v_pre uuid := current_setting('brizu_teste.pre_visivel')::uuid;
  v_u1 uuid := current_setting('brizu_teste.u1')::uuid;
  v_token text := encode(sha256(convert_to('token-teste-visivel', 'UTF8')), 'hex');
  v_token2 text := encode(sha256(convert_to('token-teste-visivel-2', 'UTF8')), 'hex');
  v_lojas_antes integer;
  r record;
  v_loja record;
BEGIN
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, expires_at)
  VALUES (v_pre, v_token, now() + interval '1 day');
  -- só as lojas da importação de teste (o banco local é compartilhado)
  SELECT count(*) INTO v_lojas_antes FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid;

  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1);
  IF NOT r.ok OR r.shop_id IS NULL OR r.error IS NOT NULL THEN
    RAISE EXCEPTION 'reivindicação válida deveria criar a loja: % %', r.ok, r.error;
  END IF;
  SELECT * INTO v_loja FROM public.shops WHERE id = r.shop_id;
  -- a loja nasce com o MESMO slug, do dono, em teste de 7 dias, fora do ar
  IF v_loja.slug IS DISTINCT FROM 'teste-catalogo-visivel-com-slug-bem-comprido-acima-de-51-zz' OR v_loja.owner_id IS DISTINCT FROM v_u1
     OR v_loja.claim_status IS DISTINCT FROM 'claimed' OR v_loja.bookings_enabled OR v_loja.marketplace_visible
     OR v_loja.trial_ends_at IS NULL OR v_loja.trial_ends_at NOT BETWEEN now() + interval '7 days' - interval '1 minute'
                                     AND now() + interval '7 days' + interval '1 minute' THEN
    RAISE EXCEPTION 'a loja reivindicada deveria manter o slug, ser do dono, em teste de 7 dias e fora do ar';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = r.shop_id AND user_id = v_u1 AND role = 'owner') THEN
    RAISE EXCEPTION 'o dono não virou membro owner da loja reivindicada';
  END IF;
  -- serviços e profissionais vêm do pré-cadastro, sem repetir nome; serviços ocultos até o dono revisar
  IF (SELECT count(*) FROM public.services WHERE shop_id = r.shop_id) <> 2
     OR EXISTS (SELECT 1 FROM public.services WHERE shop_id = r.shop_id AND public_visible)
     OR NOT EXISTS (SELECT 1 FROM public.services WHERE shop_id = r.shop_id AND name = 'Corte Degrade Teste'
                     AND price = 45.50 AND duration_minutes = 40)
     OR (SELECT count(*) FROM public.professionals WHERE shop_id = r.shop_id) <> 1 THEN
    RAISE EXCEPTION 'serviços/profissionais copiados errado do pré-cadastro';
  END IF;
  IF (SELECT row(status, claimed_shop_id, claimed_by) FROM public.pre_registered_businesses WHERE id = v_pre)
     IS DISTINCT FROM row('CLAIMED'::text, r.shop_id, v_u1) THEN
    RAISE EXCEPTION 'o pré-cadastro deveria ficar CLAIMED e ligado à loja';
  END IF;
  IF (SELECT status FROM public.pre_registration_claim_invites WHERE token_hash = v_token) IS DISTINCT FROM 'USED' THEN
    RAISE EXCEPTION 'o convite usado deveria ficar USED';
  END IF;
  IF (SELECT status FROM public.pre_registration_claim_requests
       WHERE pre_registration_id = v_pre AND requester_id = v_u1) IS DISTINCT FROM 'COMPLETED' THEN
    RAISE EXCEPTION 'o pedido de quem reivindicou deveria ficar COMPLETED';
  END IF;

  -- no catálogo, o perfil continua UM só (o pré-cadastro, agora reivindicado),
  -- mesmo com a loja na vitrine (senão ela já ficaria fora por marketplace_visible)
  UPDATE public.shops SET marketplace_visible = true WHERE id = r.shop_id;
  IF (SELECT count(*) FROM dz23_public_projection.barber_catalog_profiles WHERE shop_id = r.shop_id) <> 1 THEN
    RAISE EXCEPTION 'a loja reivindicada apareceu duplicada no catálogo';
  END IF;
  IF (SELECT claim_state FROM dz23_public_projection.barber_catalog_profiles WHERE shop_id = r.shop_id)
     IS DISTINCT FROM 'VERIFIED' THEN
    RAISE EXCEPTION 'perfil reivindicado com posse verificada deveria ficar VERIFIED';
  END IF;

  -- repetir: o convite já foi usado; um convite novo não cria outra loja
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1);
  IF r.ok OR r.error IS DISTINCT FROM 'invite_inactive' THEN
    RAISE EXCEPTION 'convite usado deveria ser recusado como inativo: %', r.error;
  END IF;
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, expires_at)
  VALUES (v_pre, v_token2, now() + interval '1 day');
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token2, v_u1);
  IF r.ok OR r.error IS DISTINCT FROM 'already_claimed' THEN
    RAISE EXCEPTION 'segunda reivindicação deveria ser already_claimed: %', r.error;
  END IF;
  IF (SELECT count(*) FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid) <> v_lojas_antes + 1 THEN
    RAISE EXCEPTION 'reivindicar de novo criou outra loja';
  END IF;

  -- a mesma loja não pode ser de dois pré-cadastros
  BEGIN
    UPDATE public.pre_registered_businesses SET claimed_shop_id = (SELECT claimed_shop_id FROM public.pre_registered_businesses WHERE id = v_pre)
     WHERE id = current_setting('brizu_teste.pre_oculto')::uuid;
    RAISE EXCEPTION 'a mesma loja foi ligada a dois pré-cadastros';
  EXCEPTION WHEN unique_violation THEN
    DECLARE v_restricao text;
    BEGIN
      GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
      IF v_restricao IS DISTINCT FROM 'pre_registered_businesses_claimed_shop_id_key' THEN
        RAISE EXCEPTION 'barrado por % e não pela unicidade de claimed_shop_id', v_restricao;
      END IF;
    END;
  END;
END $$;

-- slug já ocupado por outra loja: recusa com slug_conflict e não cria nada;
-- posse não verificada: não cria loja
DO $$
DECLARE
  v_u2 uuid := current_setting('brizu_teste.u2')::uuid;
  v_lojas integer;
  r record;
BEGIN
  SELECT count(*) INTO v_lojas FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid;
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, expires_at)
  VALUES (current_setting('brizu_teste.pre_conflito')::uuid,
          encode(sha256(convert_to('token-teste-conflito', 'UTF8')), 'hex'), now() + interval '1 day'),
         (current_setting('brizu_teste.pre_sem_posse')::uuid,
          encode(sha256(convert_to('token-teste-sem-posse', 'UTF8')), 'hex'), now() + interval '1 day');
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(
    encode(sha256(convert_to('token-teste-conflito', 'UTF8')), 'hex'), v_u2);
  IF r.ok OR r.error IS DISTINCT FROM 'slug_conflict' THEN
    RAISE EXCEPTION 'slug já ocupado deveria dar slug_conflict: % %', r.ok, r.error;
  END IF;
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(
    encode(sha256(convert_to('token-teste-sem-posse', 'UTF8')), 'hex'), v_u2);
  IF r.ok OR r.error IS DISTINCT FROM 'ownership_verification_required' THEN
    RAISE EXCEPTION 'posse não verificada deveria exigir verificação: % %', r.ok, r.error;
  END IF;
  IF (SELECT count(*) FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid) <> v_lojas THEN
    RAISE EXCEPTION 'reivindicação recusada criou loja';
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'catálogo (comportamento) OK'; END $$;

ROLLBACK;
