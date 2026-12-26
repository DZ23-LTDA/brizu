-- Comportamento do catálogo público de pré-cadastros no banco EM VIGOR
-- (correção 11, item 3: substitui conferências de texto do schema em
-- tests/integration/barber-catalog-contract.test.ts). Tudo com dados PRÓPRIOS,
-- criados nesta transação: a visão dz23_public_projection.barber_catalog_profiles,
-- a busca search_barber_catalog (como anon), a reivindicação
-- redeem_pre_registration_claim e a SEGURANÇA de pre_registration_claim_requests
-- (só pelo servidor: pela API ninguém lê, cria, muda nem apaga pedido).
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
  -- política §5: a API entrega ao visitante, do perfil não reivindicado, só nome, endereço e ramo.
  -- Por lista do que PODE vir preenchido: coluna nova com dado reprova
  DECLARE v_sobra text;
  BEGIN
    SELECT string_agg(c.key, ', ') INTO v_sobra
      FROM public.barber_catalog_profiles_scoped p, jsonb_each(to_jsonb(p)) c
     WHERE p.pre_registration_id = v_visivel::uuid
       AND c.value NOT IN ('null'::jsonb, '[]'::jsonb, '{}'::jsonb, '""'::jsonb)
       AND c.key NOT IN ('profile_id', 'pre_registration_id', 'slug', 'name', 'address', 'neighborhood',
                         'city', 'state', 'ramos', 'claim_state', 'published', 'booking_enabled',
                         'seo_indexable', 'source_kind', 'updated_at', 'cidade_busca', 'bairro_busca');
    IF v_sobra IS NOT NULL THEN
      RAISE EXCEPTION 'a API entregou do perfil não reivindicado mais que nome, endereço e ramo: %', v_sobra;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE pre_registration_id = v_visivel::uuid) THEN
      RAISE EXCEPTION 'o perfil não reivindicado sumiu da API';
    END IF;
  END;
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

-- ===== pedidos de reivindicação: só pelo servidor (20261124003371) =====
-- Antes, a pessoa criava o próprio pedido pela API com o status que quisesse, inclusive VERIFIED. Nenhuma tela lê nem
-- grava a tabela com a sessão da pessoa: nem o dono do pedido nem o super admin passam pela API.
INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, message)
VALUES (current_setting('brizu_teste.pre_visivel')::uuid, current_setting('brizu_teste.u1')::uuid, 'pedido u1'),
       (current_setting('brizu_teste.pre_visivel')::uuid, current_setting('brizu_teste.u2')::uuid, 'pedido u2');
-- u2 vira super_admin só para esta prova
INSERT INTO public.user_roles (user_id, role) VALUES (current_setting('brizu_teste.u2')::uuid, 'super_admin')
ON CONFLICT (user_id, role) DO NOTHING;
DO $$
DECLARE q text; quem text;
BEGIN
  FOREACH quem IN ARRAY ARRAY['anon', 'u1', 'u2'] LOOP
    IF quem = 'anon' THEN
      PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
      SET LOCAL ROLE anon;
    ELSE
      PERFORM set_config('request.jwt.claims', json_build_object(
        'sub', current_setting('brizu_teste.' || quem), 'role', 'authenticated', 'aal', 'aal2')::text, true);
      SET LOCAL ROLE authenticated;
    END IF;
    FOREACH q IN ARRAY ARRAY[
      -- o ataque: nascer já verificado
      format('INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, status) VALUES (%L, %L, ''VERIFIED'')',
             current_setting('brizu_teste.pre_so_marca'), current_setting('brizu_teste.u1')),
      'SELECT 1 FROM public.pre_registration_claim_requests',
      'UPDATE public.pre_registration_claim_requests SET status = ''VERIFIED''',
      'DELETE FROM public.pre_registration_claim_requests'] LOOP
      BEGIN
        EXECUTE q;
        RAISE EXCEPTION 'a API aceitou, como %: %', quem, q;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
    RESET ROLE;
  END LOOP;
END $$;
DELETE FROM public.user_roles WHERE user_id = current_setting('brizu_teste.u2')::uuid AND role = 'super_admin';
DO $$
BEGIN
  IF (SELECT count(*) FROM public.pre_registration_claim_requests
       WHERE requester_id = current_setting('brizu_teste.u2')::uuid AND status = 'PENDING') <> 1 THEN
    RAISE EXCEPTION 'o pedido da outra pessoa foi alterado ou apagado';
  END IF;
  -- reivindicar é só do servidor
  IF has_function_privilege('anon', 'public.redeem_pre_registration_claim(text,uuid,text[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.redeem_pre_registration_claim(text,uuid,text[])', 'EXECUTE') THEN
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
  v_ramos text;
  r record;
  v_loja record;
BEGIN
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, expires_at)
  VALUES (v_pre, v_token, now() + interval '1 day');
  -- só as lojas da importação de teste (o banco local é compartilhado)
  SELECT count(*) INTO v_lojas_antes FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid;

  -- a visão não inventa o ramo de quem ninguém reivindicou (20261124003451)
  IF (SELECT ramos FROM dz23_public_projection.barber_catalog_profiles WHERE pre_registration_id = v_pre) IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'pré-cadastro não reivindicado apareceu com ramo';
  END IF;
  -- sem ramo: recusa, sem estabelecimento, sem gastar o convite e sem mexer no pré-cadastro
  FOREACH v_ramos IN ARRAY ARRAY['', 'padaria', 'tattoo,padaria'] LOOP
    SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1, string_to_array(v_ramos, ','));
    IF r.ok OR r.shop_id IS NOT NULL OR r.error IS DISTINCT FROM 'ramo_required' THEN
      RAISE EXCEPTION 'resgate com ramos [%] devia pedir o ramo: % %', v_ramos, r.ok, r.error;
    END IF;
  END LOOP;
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1);
  IF r.ok OR r.error IS DISTINCT FROM 'ramo_required'
     OR (SELECT status FROM public.pre_registration_claim_invites WHERE token_hash = v_token) IS DISTINCT FROM 'ACTIVE'
     OR (SELECT claimed_shop_id FROM public.pre_registered_businesses WHERE id = v_pre) IS NOT NULL
     OR (SELECT count(*) FROM public.shops WHERE import_id = current_setting('brizu_teste.import')::uuid) <> v_lojas_antes THEN
    RAISE EXCEPTION 'o resgate sem ramo gastou o convite ou criou estabelecimento: %', r.error;
  END IF;

  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1, ARRAY['tattoo', 'salao', 'tattoo']);
  IF NOT r.ok OR r.shop_id IS NULL OR r.error IS NOT NULL THEN
    RAISE EXCEPTION 'reivindicação válida deveria criar a loja: % %', r.ok, r.error;
  END IF;
  SELECT * INTO v_loja FROM public.shops WHERE id = r.shop_id;
  -- com o ramo de quem resgatou, na ordem marcada, e nada a confirmar
  IF v_loja.ramos IS DISTINCT FROM ARRAY['tattoo', 'salao'] OR v_loja.ramos_a_confirmar THEN
    RAISE EXCEPTION 'ramo errado no resgate: % %', v_loja.ramos, v_loja.ramos_a_confirmar;
  END IF;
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
  IF (SELECT ramos FROM dz23_public_projection.barber_catalog_profiles WHERE shop_id = r.shop_id) IS DISTINCT FROM ARRAY['tattoo', 'salao'] THEN
    RAISE EXCEPTION 'reivindicado devia aparecer na busca com o próprio ramo';
  END IF;
  IF (SELECT claim_state FROM dz23_public_projection.barber_catalog_profiles WHERE shop_id = r.shop_id)
     IS DISTINCT FROM 'VERIFIED' THEN
    RAISE EXCEPTION 'perfil reivindicado com posse verificada deveria ficar VERIFIED';
  END IF;

  -- repetir: o convite já foi usado; um convite novo não cria outra loja
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token, v_u1, ARRAY['salao']);
  IF r.ok OR r.error IS DISTINCT FROM 'invite_inactive' THEN
    RAISE EXCEPTION 'convite usado deveria ser recusado como inativo: %', r.error;
  END IF;
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, expires_at)
  VALUES (v_pre, v_token2, now() + interval '1 day');
  SELECT * INTO STRICT r FROM public.redeem_pre_registration_claim(v_token2, v_u1, ARRAY['salao']);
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
    encode(sha256(convert_to('token-teste-conflito', 'UTF8')), 'hex'), v_u2, ARRAY['tattoo']);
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
