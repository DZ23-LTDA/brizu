-- Índice das comandas por abertura para Recebimentos (PLANO-BRIZU 2.3j).
-- /admin/financeiro/recebimentos lê as comandas da loja nos últimos 90 dias,
-- de TODOS os status, por cursor (opened_at, id) DECRESCENTE: a lista sem
-- busca lê as 101 mais recentes e a busca percorre a janela em páginas de
-- 1000. Esta prova, com volume:
--   * semeia 60.000 comandas numa loja de teste (abertas e fechadas, com
--     muitos empates de horário), mais 20.000 em outra loja;
--   * cria o índice com a MESMA definição de docs/deploy/indices-pos-deploy.sql
--     (aqui sem CONCURRENTLY, porque roda dentro de transação; IF NOT EXISTS
--     reaproveita o do banco se o arquivo pós-deploy já tiver rodado);
--   * exige, com EXPLAIN, que a 1ª página e uma página com cursor no meio da
--     janela usem o índice, comecem no cursor (Index Cond com opened_at <=) e
--     NÃO ordenem (sem nó Sort), lendo no máximo a página e os empates;
--   * confere que o cursor decrescente não repete nem pula: as páginas somam
--     as 60.000.
-- A consulta é a que o PostgREST monta para a tela (filtros, or do cursor,
-- order by opened_at desc, id desc, limit).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE INDEX IF NOT EXISTS comandas_loja_abertura_idx
  ON public.comandas (shop_id, opened_at, id);

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_loja uuid;
  v_loja_b uuid;
  v_janela constant timestamptz := timestamptz '2031-01-01 03:00:00+00';
  v_plano jsonb;
  v_texto text;
  v_varredura jsonb;
  v_cur_t timestamptz;
  v_cur_id uuid;
  v_lidas integer := 0;
  v_pagina integer;
  v_paginas integer := 0;
BEGIN
  -- montagem sem os gatilhos de loja (as comandas não têm gatilho de INSERT)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-indice-abertura-' || v_dona || '@teste.invalid'),
    (v_dona_b, 'prova-indice-abertura-b-' || v_dona_b || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova índice abertura', 'prova-indice-abertura-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova índice abertura B', 'prova-indice-abertura-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  SET LOCAL session_replication_role = origin;

  -- 60.000 comandas na janela, metade abertas e metade fechadas, com MUITOS
  -- empates de abertura (de 30 em 30 no mesmo segundo): o desempate pelo id é
  -- o que a paginação precisa
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at, closed_at)
  SELECT v_loja,
         CASE WHEN g % 2 = 0 THEN 'closed' ELSE 'open' END,
         100,
         v_janela + ((g / 30) * interval '1 second'),
         CASE WHEN g % 2 = 0 THEN v_janela + ((g / 30) * interval '1 second') + interval '30 minutes' END
    FROM generate_series(1, 60000) g;
  -- outra loja, no mesmo período: fora do resultado
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at)
  SELECT v_loja_b, 'open', 100, v_janela + (g * interval '1 second')
    FROM generate_series(1, 20000) g;
  ANALYZE public.comandas;

  -- 1ª página (a lista sem busca: as 101 mais recentes)
  EXECUTE format($q$
    EXPLAIN (FORMAT JSON)
    SELECT id, status, total_cents, payment_method, opened_at, closed_at
      FROM public.comandas
     WHERE shop_id = %L AND opened_at >= %L
     ORDER BY opened_at DESC, id DESC
     LIMIT 101$q$, v_loja, v_janela) INTO v_plano;
  v_texto := v_plano::text;
  IF v_texto NOT LIKE '%comandas_loja_abertura_idx%' THEN
    RAISE EXCEPTION '1ª página não usa o índice: %', v_texto;
  END IF;
  IF v_texto LIKE '%"Node Type": "Sort"%' THEN
    RAISE EXCEPTION '1ª página ordena em memória (devia sair ordenada do índice): %', v_texto;
  END IF;

  -- página com cursor no meio da janela (como a busca monta a partir da 2ª)
  SELECT opened_at, id INTO v_cur_t, v_cur_id
    FROM public.comandas
   WHERE shop_id = v_loja
   ORDER BY opened_at DESC, id DESC
   OFFSET 30000 LIMIT 1;
  EXECUTE format($q$
    EXPLAIN (FORMAT JSON)
    SELECT id, status, total_cents, payment_method, opened_at, closed_at
      FROM public.comandas
     WHERE shop_id = %L AND opened_at >= %L
       AND opened_at <= %L
       AND (opened_at < %L OR (opened_at = %L AND id < %L))
     ORDER BY opened_at DESC, id DESC
     LIMIT 1000$q$, v_loja, v_janela, v_cur_t, v_cur_t, v_cur_t, v_cur_id) INTO v_plano;
  v_texto := v_plano::text;
  IF v_texto NOT LIKE '%comandas_loja_abertura_idx%' THEN
    RAISE EXCEPTION 'página com cursor não usa o índice: %', v_texto;
  END IF;
  IF v_texto LIKE '%"Node Type": "Sort"%' THEN
    RAISE EXCEPTION 'página com cursor ordena em memória: %', v_texto;
  END IF;
  -- o índice começa NO cursor: a condição de índice traz o opened_at <= com o
  -- VALOR do cursor
  v_varredura := jsonb_path_query_first(v_plano,
    '$[0].Plan.** ? (@."Node Type" == "Index Scan" || @."Node Type" == "Index Only Scan")');
  IF v_varredura IS NULL THEN
    RAISE EXCEPTION 'a página com cursor não tem varredura de índice: %', v_texto;
  END IF;
  IF coalesce(v_varredura ->> 'Index Cond', '') NOT LIKE '%opened_at <= ''' || v_cur_t::text || '''%' THEN
    RAISE EXCEPTION 'o índice não começa no cursor (sem opened_at <= % no Index Cond): %', v_cur_t, v_texto;
  END IF;
  IF v_varredura ->> 'Scan Direction' IS DISTINCT FROM 'Backward' THEN
    RAISE EXCEPTION 'a página com cursor devia ler o índice de trás para frente: %', v_texto;
  END IF;

  -- linhas efetivamente lidas pela página com cursor: a página + os empates
  EXECUTE format($q$
    EXPLAIN (ANALYZE, FORMAT JSON)
    SELECT id, status, total_cents, payment_method, opened_at, closed_at
      FROM public.comandas
     WHERE shop_id = %L AND opened_at >= %L
       AND opened_at <= %L
       AND (opened_at < %L OR (opened_at = %L AND id < %L))
     ORDER BY opened_at DESC, id DESC
     LIMIT 1000$q$, v_loja, v_janela, v_cur_t, v_cur_t, v_cur_t, v_cur_id) INTO v_plano;
  v_varredura := jsonb_path_query_first(v_plano,
    '$[0].Plan.** ? (@."Node Type" == "Index Scan" || @."Node Type" == "Index Only Scan")');
  -- (um nó que não existe deixaria a conta em zero, por isso o nó é exigido)
  IF v_varredura IS NULL THEN
    RAISE EXCEPTION 'a página com cursor (ANALYZE) não tem varredura de índice: %', v_plano;
  END IF;
  IF coalesce((v_varredura ->> 'Rows Removed by Filter')::int, 0) > 30 THEN
    RAISE EXCEPTION 'a página com cursor descartou linhas demais (devia começar no cursor): %', v_plano;
  END IF;
  IF (v_varredura ->> 'Actual Rows')::numeric > 1000 THEN
    RAISE EXCEPTION 'a página com cursor leu mais que a página: %', v_plano;
  END IF;
  RAISE NOTICE 'plano da página com cursor (60.000 comandas): %', v_plano;

  -- o cursor decrescente percorre as 60.000 sem repetir nem pular
  v_cur_t := NULL;
  LOOP
    WITH pagina AS (
      SELECT id, opened_at
        FROM public.comandas
       WHERE shop_id = v_loja AND opened_at >= v_janela
         AND (v_cur_t IS NULL OR (opened_at <= v_cur_t
              AND (opened_at < v_cur_t OR (opened_at = v_cur_t AND id < v_cur_id))))
       ORDER BY opened_at DESC, id DESC
       LIMIT 1000
    )
    SELECT count(*),
           (SELECT opened_at FROM pagina ORDER BY opened_at, id LIMIT 1),
           (SELECT id FROM pagina ORDER BY opened_at, id LIMIT 1)
      INTO v_pagina, v_cur_t, v_cur_id
      FROM pagina;
    EXIT WHEN v_pagina = 0;
    v_lidas := v_lidas + v_pagina;
    v_paginas := v_paginas + 1;
    IF v_paginas > 70 THEN
      RAISE EXCEPTION 'o cursor não termina';
    END IF;
  END LOOP;
  IF v_lidas <> 60000 THEN
    RAISE EXCEPTION 'o cursor leu % comandas em % páginas (esperadas 60000)', v_lidas, v_paginas;
  END IF;

  RAISE NOTICE 'índice de comandas por abertura OK (% comandas em % páginas)', v_lidas, v_paginas;
END $$;

ROLLBACK;
