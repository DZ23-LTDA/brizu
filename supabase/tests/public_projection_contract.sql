-- Projeção pública do marketplace (quem não está logado).
--
-- Desenho (decidido na correção 9): anon NÃO tem SELECT em shops, services nem
-- professionals, e o RLS delas só libera membros. Por isso marketplace_shops,
-- public_services e public_professionals são views DEFINER (security_invoker
-- = false) sobre uma projeção estreita (dz23_public_projection): com invoker o
-- marketplace ficaria vazio para anon. O que protege é: só as colunas listadas
-- aqui e só as linhas do filtro (loja visível, plano ativo, pronta para agendar;
-- serviço/profissional ativos). Coluna nova numa dessas views (e-mail, telefone
-- do dono, CPF...) QUEBRA este contrato de propósito.
--
-- Pendência registrada (exige migração, fora desta correção): o COMMENT de
-- public.marketplace_shops diz "SECURITY INVOKER API wrapper", o que é falso.
DO $contract$
DECLARE
  v record;
  colunas text;
BEGIN
  FOR v IN
    SELECT * FROM (VALUES
      ('marketplace_shops', false,
       'id,slug,name,business_type,logo_url,cover_url,primary_color,branding,address,city,state,zip,latitude,longitude,phone,whatsapp_status,instagram_url,facebook_url,tiktok_url,website_url,public_domain,business_hours,marketplace_premium,created_at,updated_at,amenities,payment_methods,description,seo_indexable,ramos,city_slug,booking_start_with_professional,destaque_posicao'),
      ('public_services', false,
       'id,shop_id,name,category,price,duration_minutes,active,created_at,updated_at'),
      ('public_professionals', false,
       'id,shop_id,name,specialty,photo_url,active,created_at,updated_at,foto_propria'),
      ('marketplace_shop_stats', true,
       'shop_id,slug,avg_rating,reviews_count')
    ) AS t(nome, invoker, colunas_esperadas)
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class relation
      WHERE relation.oid = to_regclass(format('public.%I', v.nome))
        AND relation.relkind = 'v'
        AND coalesce(relation.reloptions, ARRAY[]::text[]) @> ARRAY[
          'security_barrier=true',
          'security_invoker=' || CASE WHEN v.invoker THEN 'true' ELSE 'false' END
        ]
    ) THEN
      RAISE EXCEPTION 'public projection options mismatch: % (esperado security_barrier=true, security_invoker=%)',
        v.nome, v.invoker;
    END IF;

    SELECT string_agg(attname, ',' ORDER BY attnum) INTO colunas
      FROM pg_catalog.pg_attribute
     WHERE attrelid = to_regclass(format('public.%I', v.nome))
       AND attnum > 0 AND NOT attisdropped;
    IF colunas IS DISTINCT FROM v.colunas_esperadas THEN
      RAISE EXCEPTION 'public projection columns mismatch: %; tem: %; esperado: %',
        v.nome, colunas, v.colunas_esperadas;
    END IF;

    IF NOT has_table_privilege('anon', format('public.%I', v.nome), 'SELECT')
       OR NOT has_table_privilege('authenticated', format('public.%I', v.nome), 'SELECT')
       OR NOT has_table_privilege('service_role', format('public.%I', v.nome), 'SELECT')
       OR has_table_privilege('anon', format('public.%I', v.nome), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', format('public.%I', v.nome), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN
      RAISE EXCEPTION 'public projection ACL mismatch: %', v.nome;
    END IF;

    IF to_regclass(format('dz23_public_projection.%I', v.nome)) IS NULL
       OR NOT has_table_privilege('anon', format('dz23_public_projection.%I', v.nome), 'SELECT')
    THEN
      RAISE EXCEPTION 'private public-projection boundary mismatch: %', v.nome;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.shops', 'SELECT')
     OR has_table_privilege('anon', 'public.services', 'SELECT')
     OR has_table_privilege('anon', 'public.professionals', 'SELECT')
  THEN
    RAISE EXCEPTION 'anonymous base-table access detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.marketplace_shops WHERE whatsapp_status IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'technical WhatsApp state leaked by marketplace_shops';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.public_professionals professional
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.professional_services assignment
      JOIN public.services service
        ON service.id = assignment.service_id
       AND service.shop_id = assignment.shop_id
      WHERE assignment.shop_id = professional.shop_id
        AND assignment.professional_id = professional.id
        AND service.active = true
        AND service.public_visible = true
    )
  ) THEN
    RAISE EXCEPTION 'unassigned professional leaked by public projection';
  END IF;
END;
$contract$;

-- Comportamento, como anon e numa transação desfeita: serviço e profissional
-- inativos não aparecem; loja oculta some do marketplace com tudo o que é dela.
BEGIN;

CREATE TEMP TABLE _loja_publicada ON COMMIT DROP AS
SELECT ms.id FROM public.marketplace_shops ms LIMIT 1;

DO $prep$
DECLARE
  v_loja uuid := (SELECT id FROM _loja_publicada);
  v_dona uuid;
  v_prof uuid;
  v_serv uuid;
BEGIN
  -- Banco recriado só com as migrações (CI) não tem loja publicada: cria uma,
  -- pronta para agendar, nesta transação (some no ROLLBACK do fim).
  IF v_loja IS NULL THEN
    v_dona := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at)
    VALUES (v_dona, 'contrato-projecao-' || v_dona || '@teste.invalid', now());
    INSERT INTO public.shops
      (ramos, owner_id, name, slug, address, city, state, plan_status, marketplace_visible, bookings_enabled)
    VALUES (ARRAY['barbearia'], v_dona, 'Contrato projeção pública',
            'contrato-projecao-' || substr(replace(v_dona::text, '-', ''), 1, 12),
            'Rua do Contrato, 1', 'Brasília', 'DF', 'active', true, true)
    RETURNING id INTO v_loja;
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
    VALUES (v_loja, 'Serviço do contrato', 50, 30, true, true)
    RETURNING id INTO v_serv;
    INSERT INTO public.professionals (shop_id, name, active)
    VALUES (v_loja, 'Profissional do contrato', true)
    RETURNING id INTO v_prof;
    INSERT INTO public.professional_services (shop_id, professional_id, service_id)
    VALUES (v_loja, v_prof, v_serv);
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja, d, '09:00', '18:00', false FROM generate_series(0, 6) d;
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja) THEN
      RAISE EXCEPTION 'loja criada pelo contrato não ficou publicada: %',
        (SELECT missing FROM public.shop_ready_for_bookings(v_loja) LIMIT 1);
    END IF;
    INSERT INTO _loja_publicada (id) VALUES (v_loja);
  END IF;
  -- Em QUALQUER banco: serviço ativo e público com profissional ativo ligado a
  -- ele tem de aparecer para anon (a prova positiva não depende do banco vazio).
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES ('d223a026-0000-4000-8000-0000000000c4', v_loja, 'Serviço ativo do contrato', 40, 30, true, true);
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES ('d223a026-0000-4000-8000-0000000000c5', v_loja, 'Profissional ativo do contrato', true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, 'd223a026-0000-4000-8000-0000000000c5', 'd223a026-0000-4000-8000-0000000000c4');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES ('d223a026-0000-4000-8000-0000000000c1', v_loja, 'Serviço inativo do contrato', 10, 30, false, true);
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES ('d223a026-0000-4000-8000-0000000000c2', v_loja, 'Profissional inativo do contrato', false);
  -- profissional ATIVO ligado só ao serviço INATIVO: não pode ser publicado
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES ('d223a026-0000-4000-8000-0000000000c3', v_loja, 'Profissional só com serviço inativo', true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, 'd223a026-0000-4000-8000-0000000000c3', 'd223a026-0000-4000-8000-0000000000c1');
  PERFORM set_config('contrato.loja', v_loja::text, true);
END $prep$;

SET LOCAL ROLE anon;
DO $anon$
DECLARE v_loja uuid := current_setting('contrato.loja')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja) THEN
    RAISE EXCEPTION 'loja publicada não aparece para anon';
  END IF;
  -- marketplace_shop_stats é invoker sobre a projeção (definer): anon vê a nota
  IF NOT EXISTS (SELECT 1 FROM public.marketplace_shop_stats WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'estatística da loja publicada não aparece para anon';
  END IF;
  -- o que está ativo e ligado aparece (em qualquer banco)
  IF NOT EXISTS (SELECT 1 FROM public.public_services
                  WHERE id = 'd223a026-0000-4000-8000-0000000000c4') THEN
    RAISE EXCEPTION 'serviço ativo e público não aparece para anon';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.public_professionals
                  WHERE id = 'd223a026-0000-4000-8000-0000000000c5') THEN
    RAISE EXCEPTION 'profissional ativo com serviço ativo não aparece para anon';
  END IF;
  IF EXISTS (SELECT 1 FROM public.public_services WHERE id = 'd223a026-0000-4000-8000-0000000000c1') THEN
    RAISE EXCEPTION 'serviço inativo aparece para anon';
  END IF;
  IF EXISTS (SELECT 1 FROM public.public_professionals WHERE id = 'd223a026-0000-4000-8000-0000000000c2') THEN
    RAISE EXCEPTION 'profissional inativo aparece para anon';
  END IF;
  IF EXISTS (SELECT 1 FROM public.public_professionals WHERE id = 'd223a026-0000-4000-8000-0000000000c3') THEN
    RAISE EXCEPTION 'profissional ligado só a serviço inativo aparece para anon';
  END IF;
END $anon$;
RESET ROLE;

-- o mesmo profissional, desativado depois de publicado, some da projeção
UPDATE public.professionals SET active = false
 WHERE id = 'd223a026-0000-4000-8000-0000000000c5';

SET LOCAL ROLE anon;
DO $desativado$
BEGIN
  IF EXISTS (SELECT 1 FROM public.public_professionals
              WHERE id = 'd223a026-0000-4000-8000-0000000000c5') THEN
    RAISE EXCEPTION 'profissional desativado depois de publicado ainda aparece para anon';
  END IF;
END $desativado$;
RESET ROLE;

UPDATE public.shops SET marketplace_visible = false WHERE id = current_setting('contrato.loja')::uuid;

SET LOCAL ROLE anon;
DO $oculta$
DECLARE v_loja uuid := current_setting('contrato.loja')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM public.marketplace_shop_stats WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.public_services WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.public_professionals WHERE shop_id = v_loja)
  THEN
    RAISE EXCEPTION 'loja oculta (marketplace_visible = false) ainda aparece para anon';
  END IF;
END $oculta$;
RESET ROLE;

-- loja visível de novo, mas com o plano fora de 'active': também some
UPDATE public.shops SET marketplace_visible = true, plan_status = 'past_due'
 WHERE id = current_setting('contrato.loja')::uuid;

SET LOCAL ROLE anon;
DO $sem_plano$
DECLARE v_loja uuid := current_setting('contrato.loja')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM public.marketplace_shop_stats WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.public_services WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.public_professionals WHERE shop_id = v_loja)
  THEN
    RAISE EXCEPTION 'loja com plano fora de active ainda aparece para anon';
  END IF;
END $sem_plano$;
RESET ROLE;

-- Catálogo público (pré-cadastros e lojas), lido pelo anon em
-- public.barber_catalog_profiles_scoped. Coluna nova QUEBRA este contrato de
-- propósito. O que o perfil NÃO reivindicado entrega (só nome, endereço
-- comercial e ramo; G4, migração 20261124002200) é provado executando a visão
-- em tests/sql/catalogo-comportamento.sql. cidade_busca e bairro_busca
-- (20261124003115) são só city e neighborhood sem acento nem caixa, para as
-- buscas (SECURITY INVOKER) filtrarem por igualdade pela security_barrier; as
-- buscas as tiram da resposta. tests/sql/busca-sem-acento.sql prova a origem.
DO $catalogo$
DECLARE
  esperado constant text :=
    'profile_id,pre_registration_id,shop_id,slug,name,description,address,neighborhood,city,state,phone,services,opening_hours,image_path,claim_state,published,booking_enabled,seo_indexable,source_kind,updated_at,latitude,longitude,professionals,payment_methods,amenities,social_links,instagram_url,facebook_url,tiktok_url,website_url,ramos,cidade_busca,bairro_busca';
  v_nome text;
  colunas text;
BEGIN
  FOREACH v_nome IN ARRAY ARRAY[
    'public.barber_catalog_profiles_scoped',
    'dz23_public_projection.barber_catalog_profiles_scoped',
    'dz23_public_projection.barber_catalog_profiles'
  ] LOOP
    SELECT string_agg(attname, ',' ORDER BY attnum) INTO colunas
      FROM pg_catalog.pg_attribute
     WHERE attrelid = to_regclass(v_nome) AND attnum > 0 AND NOT attisdropped;
    IF colunas IS DISTINCT FROM esperado THEN
      RAISE EXCEPTION 'catalog projection columns mismatch: %; tem: %', v_nome, colunas;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class
       WHERE oid = to_regclass(v_nome)
         AND coalesce(reloptions, ARRAY[]::text[]) @> ARRAY['security_barrier=true']
    ) THEN
      RAISE EXCEPTION 'catalog projection sem security_barrier: %', v_nome;
    END IF;
    IF has_table_privilege('anon', v_nome, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'anon pode escrever na projeção do catálogo: %', v_nome;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('anon', 'public.barber_catalog_profiles_scoped', 'SELECT') THEN
    RAISE EXCEPTION 'anon deveria ler public.barber_catalog_profiles_scoped';
  END IF;
  -- a projeção scoped do esquema dz23 também é lida pelo anon (a pública a envolve)
  IF NOT has_table_privilege('anon', 'dz23_public_projection.barber_catalog_profiles_scoped', 'SELECT') THEN
    RAISE EXCEPTION 'anon deveria ler dz23_public_projection.barber_catalog_profiles_scoped';
  END IF;
  -- a fonte oculta lê shops e pré-cadastro sem filtro: nenhum papel da API a lê
  IF has_table_privilege('anon', 'dz23_public_projection.barber_catalog_profiles', 'SELECT')
     OR has_table_privilege('authenticated', 'dz23_public_projection.barber_catalog_profiles', 'SELECT')
     OR has_table_privilege('service_role', 'dz23_public_projection.barber_catalog_profiles', 'SELECT') THEN
    RAISE EXCEPTION 'a fonte oculta do catálogo ficou legível pela API';
  END IF;
  -- a view pública é security_invoker: os papéis da API precisam de USAGE no esquema da projeção scoped
  IF NOT has_schema_privilege('anon', 'dz23_public_projection', 'USAGE')
     OR NOT has_schema_privilege('authenticated', 'dz23_public_projection', 'USAGE')
     OR NOT has_schema_privilege('service_role', 'dz23_public_projection', 'USAGE') THEN
    RAISE EXCEPTION 'um papel da API perdeu o USAGE em dz23_public_projection';
  END IF;
  -- e o USAGE vem de grant explícito aos três, nunca de PUBLIC
  IF has_schema_privilege('public', 'dz23_public_projection', 'USAGE') THEN
    RAISE EXCEPTION 'PUBLIC tem USAGE em dz23_public_projection';
  END IF;
  -- as buscas do catálogo são SECURITY INVOKER e chamam private.brizu_normalizar_busca (20261124003115):
  -- quem chama precisa de USAGE em private, além do EXECUTE na função
  IF NOT has_schema_privilege('anon', 'private', 'USAGE')
     OR NOT has_schema_privilege('authenticated', 'private', 'USAGE')
     OR NOT has_schema_privilege('service_role', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'um papel da API perdeu o USAGE em private, de que a busca do catálogo precisa';
  END IF;
  IF NOT has_function_privilege('anon', 'private.brizu_normalizar_busca(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'private.brizu_normalizar_busca(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'private.brizu_normalizar_busca(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'um papel da API perdeu o EXECUTE em private.brizu_normalizar_busca';
  END IF;
  -- e os dois vêm de grant explícito aos papéis, nunca de PUBLIC
  IF has_schema_privilege('public', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'PUBLIC tem USAGE em private';
  END IF;
  IF has_function_privilege('public', 'private.brizu_normalizar_busca(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'PUBLIC tem EXECUTE em private.brizu_normalizar_busca';
  END IF;
END $catalogo$;

ROLLBACK;
