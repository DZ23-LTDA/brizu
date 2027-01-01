-- 20261124003150: cursor e tem_mais nas buscas da vitrine.
-- Usa as duas lojas prontas da semente (ci-semente-loja-a e -b), reivindicadas aqui, e seis
-- pré-cadastros visíveis criados AQUI, todos numa cidade só desta prova. Tudo DENTRO desta transação,
-- que é desfeita.
-- Ordem da vitrine: agendamento ligado, reivindicadas, nome, id. Começo: A ("Zeta", agendamento ligado),
-- B ("Beta", agendamento desligado, reivindicada) e P1 a P6 (não reivindicados).
--   1) a página por número continua igual e passa a trazer tem_mais e proximo_cursor;
--   2) o aceite: a pessoa vê a página 1 (só A) e uma loja que ainda não apareceu (B) liga o agendamento
--      e passa para antes de A. Três "mais resultados" pelo cursor: nenhuma repetida, só B pode faltar.
--      Pelo número a página 2 repete A (prova de que o cenário é o que derrubava a paginação);
--   3) uma loja da página 1 (B, com páginas de 2) liga o agendamento: os três "mais resultados" trazem
--      todo o resto, sem repetir;
--   4) a última página: tem_mais falso e proximo_cursor nulo; cursores inválidos dão 22023;
--   5) a busca perto (service_role): distância primeiro, o cursor segue a mesma ordem; sem
--      coordenadas, a ordem do texto.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

DO $$
DECLARE
  v_a uuid;
  v_b uuid;
  v_dona uuid;
  v_import uuid;
  i integer;
BEGIN
  SELECT id, owner_id INTO v_a, v_dona FROM public.shops WHERE slug = 'ci-semente-loja-a';
  SELECT id INTO v_b FROM public.shops WHERE slug = 'ci-semente-loja-b';
  IF v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'pré-condição: as lojas da semente (ci-semente-loja-a e -b)';
  END IF;
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true, city = 'Cursorópolis', state = 'DF',
         name = 'Zeta Cursor', latitude = -15.80, longitude = -47.90
   WHERE id = v_a;
  UPDATE public.shops SET claim_status = 'claimed', marketplace_visible = true, city = 'Cursorópolis', state = 'DF',
         name = 'Beta Cursor', latitude = -15.81, longitude = -47.90, bookings_enabled = false
   WHERE id = v_b;
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_dona, 'teste-cursor.csv', 'BARBER', 'manual') RETURNING id INTO v_import;
  FOR i IN 1..6 LOOP
    INSERT INTO public.pre_registered_businesses (
      import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, city, state, services, professionals, media,
      catalog_classification, provenance_status, catalog_visible, vertical
    ) VALUES (
      v_import, 'teste', 'https://teste.invalid/cursor/' || i, 'teste-cursor-p' || i, 'PUBLISHED', 'READY',
      'UNIQUE', encode(sha256(convert_to('teste-cursor-p' || i, 'UTF8')), 'hex'),
      'Cursor P' || i, 'cursor p' || i, 'Cursorópolis', 'DF', '[]', '[]', '[]',
      'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER'
    );
  END LOOP;
  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped WHERE cidade_busca = 'cursoropolis') <> 8 THEN
    RAISE EXCEPTION 'pré-condição: 8 perfis em Cursorópolis: %',
      (SELECT count(*) FROM public.barber_catalog_profiles_scoped WHERE cidade_busca = 'cursoropolis');
  END IF;
  PERFORM set_config('brizu_teste.a', v_a::text, true);
  PERFORM set_config('brizu_teste.b', v_b::text, true);
END $$;

-- nomes dos itens, em ordem
CREATE FUNCTION pg_temp.nomes(_r jsonb) RETURNS text[]
  LANGUAGE sql AS $$
  SELECT coalesce(array_agg(i->>'name' ORDER BY o), '{}') FROM jsonb_array_elements(_r->'items') WITH ORDINALITY AS x(i, o);
$$;
-- a busca por texto desta prova, como a vitrine chama
CREATE FUNCTION pg_temp.busca(_pagina integer, _tamanho integer, _cursor text) RETURNS jsonb
  LANGUAGE sql AS $$
  SELECT public.search_barber_catalog(NULL, 'DF', 'Cursoropolis', NULL, NULL, NULL, _pagina, _tamanho, NULL, _cursor);
$$;
GRANT EXECUTE ON FUNCTION pg_temp.nomes(jsonb), pg_temp.busca(integer, integer, text) TO anon, service_role;

-- ===== 1) página por número =====
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_r jsonb;
BEGIN
  v_r := pg_temp.busca(0, 48, NULL);
  IF pg_temp.nomes(v_r) <> ARRAY['Zeta Cursor', 'Beta Cursor', 'Cursor P1', 'Cursor P2', 'Cursor P3', 'Cursor P4',
                                 'Cursor P5', 'Cursor P6'] THEN
    RAISE EXCEPTION 'ordem da vitrine: %', pg_temp.nomes(v_r);
  END IF;
  IF (v_r->>'total')::int <> 8 OR (v_r->>'tem_mais')::boolean OR v_r->>'proximo_cursor' IS NOT NULL THEN
    RAISE EXCEPTION 'página única: total 8, sem tem_mais nem cursor: %', v_r - 'items';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'items') i, jsonb_object_keys(i) k
              WHERE k LIKE 'k\_%' OR k IN ('cidade_busca', 'bairro_busca')) THEN
    RAISE EXCEPTION 'a chave da ordem ou as colunas de busca saíram na resposta';
  END IF;
  v_r := pg_temp.busca(1, 3, NULL);
  IF pg_temp.nomes(v_r) <> ARRAY['Cursor P2', 'Cursor P3', 'Cursor P4'] OR NOT (v_r->>'tem_mais')::boolean
     OR v_r->>'proximo_cursor' IS NULL OR (v_r->>'page')::int <> 1 OR (v_r->>'page_size')::int <> 3 THEN
    RAISE EXCEPTION 'página 2 de 3 por número: % %', pg_temp.nomes(v_r), v_r - 'items';
  END IF;
  -- o cursor da página por número continua dali
  v_r := pg_temp.busca(0, 3, v_r->>'proximo_cursor');
  IF pg_temp.nomes(v_r) <> ARRAY['Cursor P5', 'Cursor P6'] OR (v_r->>'tem_mais')::boolean
     OR v_r->>'proximo_cursor' IS NOT NULL OR (v_r->>'total')::int <> 8 THEN
    RAISE EXCEPTION 'cursor depois da página por número: % %', pg_temp.nomes(v_r), v_r - 'items';
  END IF;
END $$;
RESET ROLE;

-- ===== 2) o aceite: B (ainda não vista) liga o agendamento entre a página 1 e as seguintes =====
SET LOCAL ROLE anon;
CREATE TEMP TABLE cursor_vistos (rodada text, nome text) ON COMMIT DROP;
GRANT ALL ON cursor_vistos TO anon;
DO $$
DECLARE
  v_r jsonb;
BEGIN
  v_r := pg_temp.busca(0, 1, NULL);
  IF pg_temp.nomes(v_r) <> ARRAY['Zeta Cursor'] THEN
    RAISE EXCEPTION 'página 1: %', pg_temp.nomes(v_r);
  END IF;
  INSERT INTO cursor_vistos SELECT 'cursor', unnest(pg_temp.nomes(v_r));
  PERFORM set_config('brizu_teste.cursor', v_r->>'proximo_cursor', true);
END $$;
RESET ROLE;
UPDATE public.shops SET bookings_enabled = true WHERE id = current_setting('brizu_teste.b')::uuid;
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_r jsonb;
  v_c text := current_setting('brizu_teste.cursor');
  i integer;
  v_repetidos text[];
  v_faltando text[];
BEGIN
  IF (SELECT booking_enabled FROM public.barber_catalog_profiles_scoped
       WHERE shop_id = current_setting('brizu_teste.b')::uuid) IS NOT TRUE THEN
    RAISE EXCEPTION 'pré-condição: B com agendamento ligado na vitrine';
  END IF;
  FOR i IN 1..3 LOOP
    v_r := pg_temp.busca(0, 1, v_c);
    INSERT INTO cursor_vistos SELECT 'cursor', unnest(pg_temp.nomes(v_r));
    v_c := v_r->>'proximo_cursor';
  END LOOP;
  SELECT array_agg(nome) INTO v_repetidos FROM (
    SELECT nome FROM cursor_vistos WHERE rodada = 'cursor' GROUP BY nome HAVING count(*) > 1) x;
  IF v_repetidos IS NOT NULL THEN
    RAISE EXCEPTION 'cursor repetiu: %', v_repetidos;
  END IF;
  IF (SELECT count(*) FROM cursor_vistos WHERE rodada = 'cursor') <> 4 THEN
    RAISE EXCEPTION 'quatro páginas de 1 deviam trazer 4 lojas: %',
      (SELECT array_agg(nome) FROM cursor_vistos WHERE rodada = 'cursor');
  END IF;
  -- das 5 primeiras da ordem nova (B, A, P1, P2, P3), só B pode faltar
  SELECT array_agg(n) INTO v_faltando
    FROM unnest(ARRAY['Beta Cursor', 'Zeta Cursor', 'Cursor P1', 'Cursor P2', 'Cursor P3']) n
   WHERE n NOT IN (SELECT nome FROM cursor_vistos WHERE rodada = 'cursor');
  IF v_faltando IS DISTINCT FROM ARRAY['Beta Cursor'] THEN
    RAISE EXCEPTION 'só a loja que mudou de lugar podia faltar: %', v_faltando;
  END IF;
  -- pela página por número, a página 2 repete A: é este o defeito que o cursor resolve
  IF pg_temp.nomes(pg_temp.busca(1, 1, NULL)) <> ARRAY['Zeta Cursor'] THEN
    RAISE EXCEPTION 'cenário: a página 2 por número devia repetir A: %', pg_temp.nomes(pg_temp.busca(1, 1, NULL));
  END IF;
END $$;
RESET ROLE;

-- ===== 3) uma loja da página 1 liga o agendamento (páginas de 2) =====
UPDATE public.shops SET bookings_enabled = false WHERE id = current_setting('brizu_teste.b')::uuid;
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_r jsonb;
BEGIN
  v_r := pg_temp.busca(0, 2, NULL);
  IF pg_temp.nomes(v_r) <> ARRAY['Zeta Cursor', 'Beta Cursor'] THEN
    RAISE EXCEPTION 'página 1 de 2: %', pg_temp.nomes(v_r);
  END IF;
  INSERT INTO cursor_vistos SELECT 'pagina1', unnest(pg_temp.nomes(v_r));
  PERFORM set_config('brizu_teste.cursor', v_r->>'proximo_cursor', true);
END $$;
RESET ROLE;
UPDATE public.shops SET bookings_enabled = true WHERE id = current_setting('brizu_teste.b')::uuid;
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_r jsonb;
  v_c text := current_setting('brizu_teste.cursor');
  i integer;
BEGIN
  FOR i IN 1..3 LOOP
    v_r := pg_temp.busca(0, 2, v_c);
    INSERT INTO cursor_vistos SELECT 'pagina1', unnest(pg_temp.nomes(v_r));
    v_c := v_r->>'proximo_cursor';
  END LOOP;
  IF (SELECT array_agg(nome ORDER BY nome) FROM cursor_vistos WHERE rodada = 'pagina1')
     <> ARRAY['Beta Cursor', 'Cursor P1', 'Cursor P2', 'Cursor P3', 'Cursor P4', 'Cursor P5', 'Cursor P6', 'Zeta Cursor'] THEN
    RAISE EXCEPTION 'loja da página 1 ligou o agendamento: as 8, sem repetir: %',
      (SELECT array_agg(nome) FROM cursor_vistos WHERE rodada = 'pagina1');
  END IF;
  -- ===== 4) a última página e os cursores inválidos =====
  IF (v_r->>'tem_mais')::boolean OR v_r->>'proximo_cursor' IS NOT NULL THEN
    RAISE EXCEPTION 'última página: sem tem_mais e sem cursor: %', v_r - 'items';
  END IF;
  BEGIN
    PERFORM pg_temp.busca(0, 2, 'nao-e-um-cursor');
    RAISE EXCEPTION 'cursor malformado devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.busca(0, 2, repeat('a', 1001));
    RAISE EXCEPTION 'cursor longo devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
  -- cursor desta busca com outro filtro (sem a cidade): a posição não vale para outra lista
  BEGIN
    PERFORM public.search_barber_catalog(NULL, 'DF', NULL, NULL, NULL, NULL, 0, 2, NULL,
                                         (pg_temp.busca(0, 2, NULL))->>'proximo_cursor');
    RAISE EXCEPTION 'cursor com outro filtro devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
  -- cursor bem formado de outra busca (a perto)
  BEGIN
    PERFORM pg_temp.busca(0, 2, rtrim(translate(encode(convert_to(
      jsonb_build_array('p1', '0', false, false, 'x', gen_random_uuid())::text, 'UTF8'), 'base64'), E'+/\n', '-_'), '='));
    RAISE EXCEPTION 'cursor da busca perto na busca por texto devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
END $$;
RESET ROLE;

-- ===== 5) a busca perto (service_role) =====
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_r jsonb;
  v_c text;
  v_nomes text[] := '{}';
BEGIN
  -- com coordenadas (os pré-cadastros não reivindicados não têm): A a 0 km, B a 1,1 km
  v_r := public.search_barber_catalog_nearby(NULL, NULL, 'Cursoropolis', NULL, NULL, NULL, 0, 1,
                                             -15.80, -47.90, 5, NULL, NULL);
  v_nomes := v_nomes || pg_temp.nomes(v_r);
  v_c := v_r->>'proximo_cursor';
  IF NOT (v_r->>'tem_mais')::boolean OR v_c IS NULL OR (v_r->>'total')::int <> 2 THEN
    RAISE EXCEPTION 'perto, página 1: % %', pg_temp.nomes(v_r), v_r - 'items';
  END IF;
  v_r := public.search_barber_catalog_nearby(NULL, NULL, 'Cursoropolis', NULL, NULL, NULL, 0, 1,
                                             -15.80, -47.90, 5, NULL, v_c);
  v_nomes := v_nomes || pg_temp.nomes(v_r);
  IF v_nomes <> ARRAY['Zeta Cursor', 'Beta Cursor'] OR (v_r->>'tem_mais')::boolean OR v_r->>'proximo_cursor' IS NOT NULL THEN
    RAISE EXCEPTION 'perto pelo cursor: distância primeiro, sem repetir: % %', v_nomes, v_r - 'items';
  END IF;
  -- sem coordenadas: a ordem do texto, também pelo cursor
  v_nomes := '{}';
  v_c := NULL;
  LOOP
    v_r := public.search_barber_catalog_nearby(NULL, 'DF', 'Cursoropolis', NULL, NULL, NULL, 0, 3,
                                               NULL, NULL, NULL, NULL, v_c);
    v_nomes := v_nomes || pg_temp.nomes(v_r);
    v_c := v_r->>'proximo_cursor';
    EXIT WHEN v_c IS NULL;
  END LOOP;
  IF v_nomes <> pg_temp.nomes(pg_temp.busca(0, 48, NULL)) THEN
    RAISE EXCEPTION 'perto sem coordenadas pelo cursor devia dar a ordem do texto: %', v_nomes;
  END IF;
  -- cursor da perto com outro raio: erro
  BEGIN
    PERFORM public.search_barber_catalog_nearby(NULL, NULL, 'Cursoropolis', NULL, NULL, NULL, 0, 1, -15.80, -47.90, 9, NULL,
      (public.search_barber_catalog_nearby(NULL, NULL, 'Cursoropolis', NULL, NULL, NULL, 0, 1,
                                           -15.80, -47.90, 5, NULL, NULL))->>'proximo_cursor');
    RAISE EXCEPTION 'cursor da perto com outro raio devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
  -- cursor da busca por texto na perto: erro
  BEGIN
    PERFORM public.search_barber_catalog_nearby(NULL, 'DF', 'Cursoropolis', NULL, NULL, NULL, 0, 3,
                                                NULL, NULL, NULL, NULL, (pg_temp.busca(0, 1, NULL))->>'proximo_cursor');
    RAISE EXCEPTION 'cursor da busca por texto na perto devia dar erro';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'cursor_invalido' THEN RAISE; END IF;
  END;
END $$;
RESET ROLE;

ROLLBACK;
