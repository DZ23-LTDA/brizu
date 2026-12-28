-- Item 1.250 (20261124003512): o texto da busca fica gravado, sempre igual ao que a visão do catálogo mostra.
--   1) tabela fechada: anônimo, conta logada e servidor não leem nem gravam; cada papel só alcança a busca;
--   2) o texto gravado é o da visão, para todos os perfis, e muda no mesmo comando: serviço criado, renomeado, com preço novo,
--      escondido, apagado e levado para outro estabelecimento; preço por profissional; profissional que sai; nome, ramo e
--      endereço; pré-cadastro novo e reivindicado;
--   3) muitas linhas num comando refazem o texto uma vez por estabelecimento;
--   4) prontidão invalidada de uma vez: a busca continua usando o valor gravado, e quem foi suspenso, bloqueado ou oculto some
--      na hora mesmo assim; a reserva não lê o valor gravado.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local ou de teste.
BEGIN;
SELECT set_config('prova.a', (SELECT id::text FROM public.shops WHERE slug = 'ci-semente-loja-a'), true);
SELECT set_config('prova.b', (SELECT id::text FROM public.shops WHERE slug = 'ci-semente-loja-b'), true);

CREATE FUNCTION pg_temp.a() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT current_setting('prova.a')::uuid $f$;
CREATE FUNCTION pg_temp.confere(_passo text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_dif integer;
BEGIN
  SELECT count(*) INTO v_dif FROM (
    SELECT p.profile_id, to_tsvector('simple', coalesce(private.brizu_normalizar_busca(
             coalesce(p.name, '') || ' ' || coalesce(p.address, '') || ' ' || coalesce(p.neighborhood, '') || ' ' ||
             coalesce(p.city, '') || ' ' || coalesce(p.state, '') || ' ' || coalesce(p.services::text, '') || ' ' ||
             public.brizu_ramos_texto(p.ramos)), '')) AS texto, private.brizu_normalizar_busca(p.services::text) AS servicos
      FROM public.barber_catalog_profiles_scoped p) AS v
    FULL JOIN private.brizu_busca_texto b ON b.perfil = v.profile_id
   WHERE b.texto IS DISTINCT FROM v.texto OR b.servicos IS DISTINCT FROM v.servicos;
  IF v_dif > 0 THEN RAISE EXCEPTION '%: % perfis com o texto velho', _passo, v_dif; END IF;
END $f$;
CREATE FUNCTION pg_temp.acha(_texto text, _servico text DEFAULT NULL) RETURNS boolean LANGUAGE sql AS $f$
  SELECT public.search_barber_catalog(_texto, NULL, NULL, NULL, _servico, NULL, 0, 48) @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('shop_id', pg_temp.a())))
$f$;
CREATE FUNCTION pg_temp.exige(_ok boolean, _passo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION '%', _passo; END IF;
  PERFORM pg_temp.confere(_passo);
END $f$;

UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true, bookings_enabled = true
 WHERE id IN (pg_temp.a(), current_setting('prova.b')::uuid);
SELECT pg_temp.confere('início');

-- 1) porta por papel
DO $$
DECLARE
  r text; c text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(r, 'private.brizu_busca_texto', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
      RAISE EXCEPTION 'texto da busca aberto para %', r;
    END IF;
    IF has_function_privilege(r, 'private.brizu_refazer_texto_da_busca(uuid[], uuid[])', 'EXECUTE') THEN
      RAISE EXCEPTION 'refazer o texto aberto para %', r;
    END IF;
    EXECUTE format('SET LOCAL ROLE %I', r);
    BEGIN
      PERFORM 1 FROM private.brizu_busca_texto;
      RAISE EXCEPTION '% leu a tabela', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM public.search_barber_catalog('corte');
    RESET ROLE;
  END LOOP;
  SELECT string_agg(column_name, ',' ORDER BY column_name) INTO c FROM information_schema.columns
   WHERE table_schema = 'private' AND table_name = 'brizu_busca_texto';
  IF c <> 'perfil,pre_cadastro,servicos,shop_id,texto' THEN RAISE EXCEPTION 'colunas a mais no texto da busca: %', c; END IF;
END $$;

-- 2) cada mudança vale no comando seguinte
INSERT INTO public.services (shop_id, name, category, price, duration_minutes, active, public_visible)
VALUES (pg_temp.a(), 'Massagem Tântala', 'Bem-estar', 77, 30, true, true);
SELECT pg_temp.exige(pg_temp.acha('tantala') AND pg_temp.acha('TÂNTALA') AND pg_temp.acha(NULL, 'tantala'), 'serviço criado');
UPDATE public.services SET name = 'Massagem Quíron' WHERE shop_id = pg_temp.a() AND name = 'Massagem Tântala';
SELECT pg_temp.exige(pg_temp.acha('quiron') AND NOT pg_temp.acha('tantala'), 'serviço renomeado');
UPDATE public.services SET price = 81 WHERE shop_id = pg_temp.a() AND name = 'Massagem Quíron';
SELECT pg_temp.exige(pg_temp.acha('quiron', '"valor_centavos": 8100'), 'preço novo');
INSERT INTO public.professional_services (shop_id, professional_id, service_id, price)
SELECT s.shop_id, p.id, s.id, 60 FROM public.services s JOIN LATERAL (SELECT id FROM public.professionals WHERE shop_id = s.shop_id AND active ORDER BY id LIMIT 1) p ON true
 WHERE s.shop_id = pg_temp.a() AND s.name = 'Massagem Quíron';
SELECT pg_temp.exige(pg_temp.acha(NULL, '"valor_centavos": 6000'), 'preço por profissional');
UPDATE public.professionals SET active = false WHERE id IN (SELECT ps.professional_id FROM public.professional_services ps WHERE ps.shop_id = pg_temp.a() AND ps.price = 60);
SELECT pg_temp.exige(NOT pg_temp.acha(NULL, '"valor_centavos": 6000'), 'profissional que sai leva o preço dele');
UPDATE public.professionals SET active = true WHERE shop_id = pg_temp.a();
SELECT pg_temp.confere('profissional de volta');
UPDATE public.professionals SET name = 'Zoroastro Prova' WHERE shop_id = pg_temp.a();
SELECT pg_temp.exige(NOT pg_temp.acha('zoroastro'), 'nome de profissional não entra no texto');
DELETE FROM public.professional_services WHERE shop_id = pg_temp.a() AND price = 60;
SELECT pg_temp.confere('preço por profissional apagado');
UPDATE public.services SET public_visible = false WHERE shop_id = pg_temp.a() AND name = 'Massagem Quíron';
SELECT pg_temp.exige(NOT pg_temp.acha('quiron'), 'serviço escondido');
DELETE FROM public.services WHERE shop_id = pg_temp.a() AND name = 'Massagem Quíron';
SELECT pg_temp.confere('serviço apagado');
INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible) VALUES (pg_temp.a(), 'Levado Prova', 10, 30, true, true);
SELECT pg_temp.exige(pg_temp.acha('levado'), 'serviço antes de mudar de estabelecimento');
UPDATE public.services SET shop_id = current_setting('prova.b')::uuid WHERE shop_id = pg_temp.a() AND name = 'Levado Prova';
SELECT pg_temp.exige(NOT pg_temp.acha('levado') AND public.search_barber_catalog('levado') #>> '{items,0,shop_id}' = current_setting('prova.b'),
                     'serviço levado para outro estabelecimento sai de um e entra no outro');
DELETE FROM public.services WHERE name = 'Levado Prova';
UPDATE public.shops SET name = 'Órion Prova', address = 'Rua Ícaro, 9' WHERE id = pg_temp.a();
SELECT pg_temp.exige(pg_temp.acha('orion icaro'), 'nome e endereço');

INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
SELECT owner_id, 'prova-3512.csv', 'BARBER', 'manual' FROM public.shops WHERE id = pg_temp.a();
INSERT INTO public.pre_registered_businesses (import_id, source, source_url, slug, status, readiness, identity_classification, record_hash, name,
  normalized_name, city, state, neighborhood, services, professionals, media, catalog_classification, provenance_status, catalog_visible, vertical)
SELECT id, 'teste', 'https://teste.invalid/3512', 'prova-3512', 'PUBLISHED', 'READY', 'UNIQUE', encode(sha256('prova-3512'), 'hex'), 'Vésper Prova',
  'vesper prova', 'Brasília', 'DF', 'Águas', '[]', '[]', '[]', 'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER' FROM public.marketplace_imports WHERE filename = 'prova-3512.csv';
SELECT pg_temp.exige((public.search_barber_catalog('vesper aguas')->>'total')::int = 1, 'pré-cadastro novo');
UPDATE public.pre_registered_businesses SET claimed_shop_id = pg_temp.a() WHERE slug = 'prova-3512';
SELECT pg_temp.exige((public.search_barber_catalog('vesper')->>'total')::int = 0 AND pg_temp.acha('orion aguas'), 'pré-cadastro reivindicado');
DELETE FROM public.pre_registered_businesses WHERE slug = 'prova-3512';
SELECT pg_temp.exige(pg_temp.acha('orion'), 'pré-cadastro apagado: volta o do estabelecimento');

-- 3) 500 serviços num comando: o texto do estabelecimento é gravado uma vez
CREATE TEMP TABLE antes ON COMMIT DROP AS SELECT pg_stat_get_xact_tuples_inserted('private.brizu_busca_texto'::regclass) AS n;
INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
SELECT pg_temp.a(), 'Lote ' || g, 10, 30, true, true FROM generate_series(1, 500) g;
DO $$
DECLARE
  v bigint := pg_stat_get_xact_tuples_inserted('private.brizu_busca_texto'::regclass) - (SELECT n FROM antes);
BEGIN
  IF v <> 1 THEN RAISE EXCEPTION '500 serviços gravaram o texto % vezes', v; END IF;
END $$;
SELECT pg_temp.exige(pg_temp.acha('lote 377'), 'lote de serviços');
DELETE FROM public.services WHERE shop_id = pg_temp.a() AND name LIKE 'Lote %';
SELECT pg_temp.confere('lote apagado');

-- 4) invalidação geral
SELECT public.brizu_reavaliar_prontidao(5000);
-- sem filtro nenhum, ou com filtro em branco, a lista vem inteira
SELECT pg_temp.exige(pg_temp.acha(NULL) AND pg_temp.acha('  ', '  '), 'busca sem filtro');
SELECT pg_temp.exige((public.search_barber_catalog()->>'total')::int = (SELECT count(*) FROM public.barber_catalog_profiles_scoped)
                     AND (public.search_barber_catalog_nearby()->>'total')::int = (SELECT count(*) FROM public.barber_catalog_profiles_scoped),
                     'busca sem filtro traz todos os perfis');
CREATE TEMP TABLE lista ON COMMIT DROP AS SELECT public.search_barber_catalog() AS antes;
SELECT private.brizu_invalidar_prontidao();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE NOT refazer) THEN RAISE EXCEPTION 'a invalidação geral não marcou todos'; END IF;
  IF public.search_barber_catalog() IS DISTINCT FROM (SELECT antes FROM lista) THEN RAISE EXCEPTION 'a busca mudou com a prontidão invalidada'; END IF;
  -- o valor gravado é o que aparece
  UPDATE private.brizu_prontidao_loja SET pronta = NOT pronta WHERE shop_id = pg_temp.a();
  IF public.search_barber_catalog() IS NOT DISTINCT FROM (SELECT antes FROM lista) THEN RAISE EXCEPTION 'com tudo invalidado, a busca fez a conta na hora'; END IF;
  UPDATE private.brizu_prontidao_loja SET pronta = NOT pronta WHERE shop_id = pg_temp.a();
END $$;
-- o ataque: o valor gravado diz pronto, e o estabelecimento é tirado do ar
SAVEPOINT oculto;
SELECT set_config('prova.perfil', (SELECT profile_id::text FROM public.barber_catalog_profiles_scoped WHERE shop_id = pg_temp.a()), true);
SELECT pg_temp.exige(EXISTS (SELECT 1 FROM private.brizu_buscar_no_texto(NULL, NULL) t WHERE t.perfil::text = current_setting('prova.perfil')), 'visível, a rotina entrega');
UPDATE public.shops SET marketplace_visible = false WHERE id = pg_temp.a();
SELECT private.brizu_invalidar_prontidao();
UPDATE private.brizu_prontidao_loja SET pronta = true WHERE shop_id = pg_temp.a();
SELECT pg_temp.exige(NOT pg_temp.acha('orion') AND NOT pg_temp.acha(NULL)
                     AND NOT EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = pg_temp.a()), 'oculto some com tudo invalidado');
SELECT pg_temp.exige(NOT public.shop_is_bookable(pg_temp.a()), 'oculto não recebe reserva');
-- o visitante executa a rotina que lê o texto: ela não entrega o oculto nem nada fora do catálogo que ele já vê
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_buscar_no_texto(NULL, NULL) t WHERE t.perfil::text = current_setting('prova.perfil')) THEN
    RAISE EXCEPTION 'o visitante recebeu o perfil oculto';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_buscar_no_texto(NULL, NULL) t
               FULL JOIN public.barber_catalog_profiles_scoped p ON p.profile_id = t.perfil
              WHERE t.perfil IS NULL OR p.profile_id IS NULL) THEN
    RAISE EXCEPTION 'a rotina não entrega ao visitante exatamente o catálogo que ele já vê';
  END IF;
END $$;
RESET ROLE;
ROLLBACK TO SAVEPOINT oculto;
SAVEPOINT suspenso;
UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.a();
SELECT private.brizu_invalidar_prontidao();
UPDATE private.brizu_prontidao_loja SET pronta = true WHERE shop_id = pg_temp.a();
SELECT pg_temp.exige(NOT pg_temp.acha('orion') AND NOT pg_temp.acha(NULL)
                     AND NOT EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = pg_temp.a()), 'suspenso some com tudo invalidado');
SELECT pg_temp.exige(NOT public.shop_is_bookable(pg_temp.a()), 'suspenso não recebe reserva');
ROLLBACK TO SAVEPOINT suspenso;
-- plano vencido: a página fica, e a reserva recusa mesmo com o valor gravado dizendo pronto
UPDATE public.shops SET plan_status = 'past_due', plan_expires_at = now() - interval '20 days', trial_ends_at = now() - interval '40 days' WHERE id = pg_temp.a();
DELETE FROM public.subscription_overrides WHERE shop_id = pg_temp.a();
SELECT private.brizu_invalidar_prontidao();
UPDATE private.brizu_prontidao_loja SET pronta = true WHERE shop_id = pg_temp.a();
SELECT pg_temp.exige(NOT public.shop_is_bookable(pg_temp.a()), 'a reserva não lê o valor gravado');
SELECT public.brizu_reavaliar_prontidao(5000);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_prontidao_loja WHERE refazer) THEN RAISE EXCEPTION 'a rotina deixou estabelecimento por refazer'; END IF;
  IF (SELECT pronta FROM private.brizu_prontidao_loja WHERE shop_id = pg_temp.a()) THEN RAISE EXCEPTION 'a rotina não corrigiu o valor gravado'; END IF;
END $$;
ROLLBACK;
