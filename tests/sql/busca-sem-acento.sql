-- 20261124003115: a busca da vitrine sem acento nem caixa.
-- Usa a loja pronta da semente (ci-semente-loja-a) e um pré-cadastro visível criado AQUI, e muda o que
-- precisa DENTRO desta transação, que é desfeita.
--   1) o normalizador: acentos maiúsculos e minúsculos, ç, espaços repetidos; vazio = NULL;
--      IMMUTABLE e sem LEAKPROOF; anon pode executar (as buscas rodam como quem chama);
--   2) cidade: com e sem acento, maiúsculas, espaços a mais acham a loja e o pré-cadastro; outra
--      cidade não; "%" não é curinga;
--   3) bairro (só o pré-cadastro tem, como o neighborhood da view);
--   4) texto livre e serviço sem acento, nas duas buscas e na conferência do dia;
--   5) as colunas de busca não saem na resposta; na view, só formas de city e neighborhood.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
-- AVISO: cidade_busca e bairro_busca são colunas geradas STORED, gravadas com o corpo de
-- private.brizu_normalizar_busca vigente na escrita. Mudar o corpo dessa função exige recriar as colunas
-- geradas e o índice idx_shops_cidade_busca na mesma migração (roteiro de deploy, item 1.34); senão as linhas
-- antigas ficam com a forma velha e somem da busca sem erro.
BEGIN;

DO $$
DECLARE
  v_a uuid;
  v_dona uuid;
  v_import uuid;
  v_pre uuid;
BEGIN
  SELECT id, owner_id INTO v_a, v_dona FROM public.shops WHERE slug = 'ci-semente-loja-a';
  IF v_a IS NULL THEN
    RAISE EXCEPTION 'pré-condição: a loja da semente (ci-semente-loja-a)';
  END IF;
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true,
         city = 'São Sebastião', state = 'DF', latitude = -15.90, longitude = -47.77
   WHERE id = v_a;
  UPDATE public.services SET name = 'Corte Degradê Açaí'
   WHERE shop_id = v_a AND name = 'Corte da semente';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pré-condição: o serviço "Corte da semente" da loja A';
  END IF;

  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_dona, 'teste-acento.csv', 'BARBER', 'manual') RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (
    import_id, source, source_url, slug, status, readiness, identity_classification,
    record_hash, name, normalized_name, city, neighborhood, state, services, professionals, media,
    catalog_classification, provenance_status, catalog_visible, vertical
  ) VALUES (
    v_import, 'teste', 'https://teste.invalid/acento/1', 'teste-acento-pre', 'IMPORTED', 'READY',
    'UNIQUE', encode(sha256(convert_to('teste-acento-pre', 'UTF8')), 'hex'),
    'Barbearia Pé de Moleque', 'barbearia pe de moleque', 'São Sebastião', 'Vila São José', 'DF',
    '[{"nome":"Barba Clássica"}]', '[]', '[]', 'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER'
  ) RETURNING id INTO v_pre;

  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped
       WHERE shop_id = v_a OR pre_registration_id = v_pre) <> 2 THEN
    RAISE EXCEPTION 'pré-condição: a loja A e o pré-cadastro no catálogo';
  END IF;
  PERFORM set_config('brizu_teste.a', v_a::text, true);
  PERFORM set_config('brizu_teste.pre', v_pre::text, true);
END $$;

-- ===== 1) o normalizador e as colunas (como dono) =====
DO $$
DECLARE
  v_f record;
BEGIN
  IF private.brizu_normalizar_busca('  SÃO   Sebastião  ') IS DISTINCT FROM 'sao sebastiao' THEN
    RAISE EXCEPTION 'maiúsculas acentuadas e espaços: %', private.brizu_normalizar_busca('  SÃO   Sebastião  ');
  END IF;
  IF private.brizu_normalizar_busca('ÇAÇÁ ÉÊÍÓÔÕÚÜ àâãéêíóôõúüç ñ') IS DISTINCT FROM 'caca eeiooouu aaaeeiooouuc n' THEN
    RAISE EXCEPTION 'tabela de acentos: %', private.brizu_normalizar_busca('ÇAÇÁ ÉÊÍÓÔÕÚÜ àâãéêíóôõúüç ñ');
  END IF;
  IF private.brizu_normalizar_busca('   ') IS NOT NULL OR private.brizu_normalizar_busca(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'vazio e NULL deviam virar NULL';
  END IF;
  -- pontuação fica (o texto livre usa a sintaxe do websearch_to_tsquery: "-barba")
  IF private.brizu_normalizar_busca('Corte -Barba "Fade"') IS DISTINCT FROM 'corte -barba "fade"' THEN
    RAISE EXCEPTION 'a pontuação devia ficar: %', private.brizu_normalizar_busca('Corte -Barba "Fade"');
  END IF;
  SELECT p.provolatile, p.proleakproof, p.prosecdef INTO v_f
    FROM pg_proc p WHERE p.oid = 'private.brizu_normalizar_busca(text)'::regprocedure;
  IF v_f.provolatile <> 'i' OR v_f.proleakproof OR v_f.prosecdef THEN
    RAISE EXCEPTION 'normalizador: IMMUTABLE, sem LEAKPROOF e sem SECURITY DEFINER (%)', v_f;
  END IF;
  IF NOT has_function_privilege('anon', 'private.brizu_normalizar_busca(text)', 'EXECUTE')
     OR has_function_privilege('public', 'private.brizu_normalizar_busca(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'normalizador: anon executa, PUBLIC não';
  END IF;
  -- as colunas geradas seguem o dado (UPDATE da cidade muda a coluna)
  IF (SELECT cidade_busca FROM public.shops WHERE id = current_setting('brizu_teste.a')::uuid)
     IS DISTINCT FROM 'sao sebastiao' THEN
    RAISE EXCEPTION 'shops.cidade_busca';
  END IF;
  IF (SELECT bairro_busca FROM public.pre_registered_businesses
       WHERE id = current_setting('brizu_teste.pre')::uuid) IS DISTINCT FROM 'vila sao jose' THEN
    RAISE EXCEPTION 'pre_registered_businesses.bairro_busca';
  END IF;
  -- na view, as colunas vêm da MESMA origem de city e neighborhood: no ramo da loja o bairro é NULL
  IF EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped
              WHERE cidade_busca IS DISTINCT FROM private.brizu_normalizar_busca(city)
                 OR bairro_busca IS DISTINCT FROM private.brizu_normalizar_busca(neighborhood)) THEN
    RAISE EXCEPTION 'cidade_busca/bairro_busca da view diferem de city/neighborhood normalizados';
  END IF;
END $$;

-- ===== 2-5) como visitante (anon), como a vitrine chama =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_pre uuid := current_setting('brizu_teste.pre')::uuid;
  v_r jsonb;
  v_ids uuid[];
  v_c text;
  -- o id de cada item (loja ou pré-cadastro), em ordem, só dos pedidos
  ids_de constant text := $q$SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}')
                             FROM (SELECT coalesce((i->>'shop_id')::uuid, (i->>'pre_registration_id')::uuid) AS id
                                     FROM jsonb_array_elements($1->'items') i) x
                            WHERE x.id = ANY ($2)$q$;
  v_as_duas uuid[];
BEGIN
  SELECT array_agg(x ORDER BY x) INTO v_as_duas FROM unnest(ARRAY[v_a, v_pre]) x;
  -- cidade: com acento, sem acento, maiúsculas, espaços e ç
  FOREACH v_c IN ARRAY ARRAY['São Sebastião', 'sao sebastiao', 'SAO SEBASTIAO', '  são   sebastião ', 'SÃO SEBASTIÃO'] LOOP
    EXECUTE ids_de INTO v_ids
      USING public.search_barber_catalog(NULL, 'DF', v_c, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
    IF v_ids IS DISTINCT FROM v_as_duas THEN
      RAISE EXCEPTION 'cidade "%": deviam vir a loja e o pré-cadastro: %', v_c, v_ids;
    END IF;
  END LOOP;
  -- outra cidade e o "%" (não é curinga): nenhuma
  FOREACH v_c IN ARRAY ARRAY['Sobradinho', '%', 'sao%', 'Sao Sebastia'] LOOP
    EXECUTE ids_de INTO v_ids
      USING public.search_barber_catalog(NULL, 'DF', v_c, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
    IF v_ids <> '{}' THEN
      RAISE EXCEPTION 'cidade "%" não devia trazer nada: %', v_c, v_ids;
    END IF;
  END LOOP;
  -- bairro: só o pré-cadastro (a loja não mostra bairro na view)
  FOREACH v_c IN ARRAY ARRAY['Vila São José', 'vila sao jose', 'VILA  SÃO JOSÉ'] LOOP
    EXECUTE ids_de INTO v_ids
      USING public.search_barber_catalog(NULL, 'DF', 'sao sebastiao', v_c, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
    IF v_ids IS DISTINCT FROM ARRAY[v_pre] THEN
      RAISE EXCEPTION 'bairro "%": só o pré-cadastro: %', v_c, v_ids;
    END IF;
  END LOOP;
  -- texto livre: nome, cidade e serviço sem acento
  FOREACH v_c IN ARRAY ARRAY['degrade', 'DEGRADÊ', 'acai', 'sao sebastiao'] LOOP
    EXECUTE ids_de INTO v_ids
      USING public.search_barber_catalog(v_c, NULL, NULL, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
    IF NOT (v_ids @> ARRAY[v_a]) THEN
      RAISE EXCEPTION 'texto "%" devia trazer a loja: %', v_c, v_ids;
    END IF;
  END LOOP;
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog('pe de moleque', NULL, NULL, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
  IF v_ids IS DISTINCT FROM ARRAY[v_pre] THEN
    RAISE EXCEPTION 'texto "pe de moleque" devia trazer o pré-cadastro: %', v_ids;
  END IF;
  -- a negação do websearch continua valendo
  EXECUTE ids_de INTO v_ids
    USING public.search_barber_catalog('sebastiao -degrade', NULL, NULL, NULL, NULL, NULL, 0, 48), ARRAY[v_a, v_pre];
  IF v_ids @> ARRAY[v_a] THEN
    RAISE EXCEPTION '"-degrade" devia tirar a loja: %', v_ids;
  END IF;
  -- serviço: sem acento e maiúsculas
  FOREACH v_c IN ARRAY ARRAY['degrade acai', 'CORTE DEGRADÊ', 'Açaí'] LOOP
    EXECUTE ids_de INTO v_ids
      USING public.search_barber_catalog(NULL, 'DF', NULL, NULL, v_c, NULL, 0, 48), ARRAY[v_a, v_pre];
    IF NOT (v_ids @> ARRAY[v_a]) THEN
      RAISE EXCEPTION 'serviço "%" devia trazer a loja: %', v_c, v_ids;
    END IF;
  END LOOP;
  -- a conferência do dia também compara o serviço sem acento
  IF NOT public.brizu_catalogo_atende_no_dia(v_a, (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1, 'degrade acai') THEN
    RAISE EXCEPTION 'brizu_catalogo_atende_no_dia devia achar "degrade acai"';
  END IF;
  IF public.brizu_catalogo_atende_no_dia(v_a, (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1, 'escova') THEN
    RAISE EXCEPTION 'brizu_catalogo_atende_no_dia não devia achar "escova"';
  END IF;
  -- as colunas de busca não saem na resposta
  v_r := public.search_barber_catalog(NULL, 'DF', 'sao sebastiao', NULL, NULL, NULL, 0, 48);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i
              WHERE i ? 'cidade_busca' OR i ? 'bairro_busca') THEN
    RAISE EXCEPTION 'cidade_busca/bairro_busca saíram na resposta da busca';
  END IF;
END $$;
RESET ROLE;

-- ===== a busca perto (service_role) com cidade e serviço sem acento =====
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_r jsonb;
BEGIN
  v_r := public.search_barber_catalog_nearby(NULL, NULL, 'SAO SEBASTIAO', NULL, 'degrade', NULL, 0, 48,
                                             -15.90, -47.77, 5);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i WHERE (i->>'shop_id')::uuid = v_a) THEN
    RAISE EXCEPTION 'a busca perto devia trazer a loja por cidade e serviço sem acento: %', v_r->'total';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i
              WHERE i ? 'cidade_busca' OR i ? 'bairro_busca') THEN
    RAISE EXCEPTION 'cidade_busca/bairro_busca saíram na resposta da busca perto';
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
