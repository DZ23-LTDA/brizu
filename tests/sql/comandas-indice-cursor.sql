-- Índice das comandas fechadas para Pagamentos por método (PLANO-BRIZU 2.3h).
-- /admin/financeiro/cartoes lê as comandas FECHADAS da loja no período por
-- cursor (closed_at, id), em páginas de 1000. Esta prova, com volume:
--   * semeia 60.000 comandas fechadas numa loja de teste, mais 20.000 abertas
--     nela e 20.000 fechadas em outra loja (o índice não pode misturar);
--   * cria o índice com a MESMA definição de docs/deploy/indices-pos-deploy.sql
--     (aqui sem CONCURRENTLY, porque roda dentro de transação; IF NOT EXISTS
--     reaproveita o do banco se o arquivo pós-deploy já tiver rodado);
--   * exige, com EXPLAIN, que a 1ª página e uma página com cursor no meio do
--     mês usem o índice, comecem no cursor (Index Cond com closed_at >=) e NÃO
--     ordenem (sem nó Sort), lendo no máximo a página e os empates;
--   * confere que o cursor não repete nem pula: as páginas somam as 60.000.
-- A consulta é a que o PostgREST monta para a tela (filtros, or do cursor,
-- order by closed_at, id, limit 1000).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE INDEX IF NOT EXISTS comandas_loja_fechadas_cursor_idx
  ON public.comandas (shop_id, closed_at, id)
  WHERE status = 'closed';

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_loja uuid;
  v_loja_b uuid;
  v_ini constant timestamptz := timestamptz '2031-03-01 03:00:00+00';
  v_fim constant timestamptz := timestamptz '2031-04-01 03:00:00+00';
  v_plano jsonb;
  v_texto text;
  v_cur_t timestamptz;
  v_cur_id uuid;
  v_lidas integer := 0;
  v_pagina integer;
  v_paginas integer := 0;
BEGIN
  -- montagem sem os gatilhos de loja (as comandas não têm gatilho de INSERT)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-indice-comandas-' || v_dona || '@teste.invalid'),
    (v_dona_b, 'prova-indice-comandas-b-' || v_dona_b || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova índice comandas', 'prova-indice-comandas-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova índice comandas B', 'prova-indice-comandas-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  SET LOCAL session_replication_role = origin;

  -- 60.000 fechadas no mês, com MUITOS empates de horário (de 30 em 30 linhas
  -- no mesmo segundo): o desempate pelo id é o que a paginação precisa
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at)
  SELECT v_loja, 'closed', 100, v_ini + ((g / 30) * interval '1 second')
    FROM generate_series(1, 60000) g;
  -- abertas da mesma loja e fechadas de outra loja: fora do resultado
  INSERT INTO public.comandas (shop_id, status, total_cents)
  SELECT v_loja, 'open', 100 FROM generate_series(1, 20000);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at)
  SELECT v_loja_b, 'closed', 100, v_ini + (g * interval '1 second')
    FROM generate_series(1, 20000) g;
  ANALYZE public.comandas;

  -- 1ª página
  EXECUTE format($q$
    EXPLAIN (FORMAT JSON)
    SELECT id, total_cents, discount_cents, payment_method, closed_at, status
      FROM public.comandas
     WHERE shop_id = %L AND status = 'closed'
       AND closed_at >= %L AND closed_at < %L
     ORDER BY closed_at, id
     LIMIT 1000$q$, v_loja, v_ini, v_fim) INTO v_plano;
  v_texto := v_plano::text;
  IF v_texto NOT LIKE '%comandas_loja_fechadas_cursor_idx%' THEN
    RAISE EXCEPTION '1ª página não usa o índice: %', v_texto;
  END IF;
  IF v_texto LIKE '%"Node Type": "Sort"%' THEN
    RAISE EXCEPTION '1ª página ordena em memória (devia sair ordenada do índice): %', v_texto;
  END IF;

  -- página com cursor no meio do mês (como a tela monta a partir da 2ª)
  SELECT closed_at, id INTO v_cur_t, v_cur_id
    FROM public.comandas
   WHERE shop_id = v_loja AND status = 'closed'
   ORDER BY closed_at, id
   OFFSET 30000 LIMIT 1;
  EXECUTE format($q$
    EXPLAIN (FORMAT JSON)
    SELECT id, total_cents, discount_cents, payment_method, closed_at, status
      FROM public.comandas
     WHERE shop_id = %L AND status = 'closed'
       AND closed_at >= %L AND closed_at < %L
       AND closed_at >= %L
       AND (closed_at > %L OR (closed_at = %L AND id > %L))
     ORDER BY closed_at, id
     LIMIT 1000$q$, v_loja, v_ini, v_fim, v_cur_t, v_cur_t, v_cur_t, v_cur_id) INTO v_plano;
  v_texto := v_plano::text;
  IF v_texto NOT LIKE '%comandas_loja_fechadas_cursor_idx%' THEN
    RAISE EXCEPTION 'página com cursor não usa o índice: %', v_texto;
  END IF;
  IF v_texto LIKE '%"Node Type": "Sort"%' THEN
    RAISE EXCEPTION 'página com cursor ordena em memória: %', v_texto;
  END IF;
  -- o índice começa NO cursor: a condição de índice traz o closed_at >= com o
  -- VALOR do cursor (não só o início do período, que também é closed_at >=)
  IF coalesce(jsonb_path_query_first(v_plano,
        '$[0].Plan.** ? (@."Node Type" == "Index Scan" || @."Node Type" == "Index Only Scan")')
        ->> 'Index Cond', '') NOT LIKE '%closed_at >= ''' || v_cur_t::text || '''%' THEN
    RAISE EXCEPTION 'o índice não começa no cursor (sem closed_at >= % no Index Cond): %', v_cur_t, v_texto;
  END IF;

  -- linhas efetivamente lidas pela página com cursor: a página + os empates
  EXECUTE format($q$
    EXPLAIN (ANALYZE, FORMAT JSON)
    SELECT id FROM public.comandas
     WHERE shop_id = %L AND status = 'closed'
       AND closed_at >= %L AND closed_at < %L
       AND closed_at >= %L
       AND (closed_at > %L OR (closed_at = %L AND id > %L))
     ORDER BY closed_at, id
     LIMIT 1000$q$, v_loja, v_ini, v_fim, v_cur_t, v_cur_t, v_cur_t, v_cur_id) INTO v_plano;
  -- (Index Scan ou Index Only Scan: o plano real é o segundo; um nó que não
  -- existe deixaria a conta em zero, por isso o nó é exigido)
  IF jsonb_path_query_first(v_plano,
       '$[0].Plan.** ? (@."Node Type" == "Index Scan" || @."Node Type" == "Index Only Scan")') IS NULL THEN
    RAISE EXCEPTION 'a página com cursor não tem varredura de índice: %', v_plano;
  END IF;
  IF coalesce((jsonb_path_query_first(v_plano,
         '$[0].Plan.** ? (@."Node Type" == "Index Scan" || @."Node Type" == "Index Only Scan")')
                ->> 'Rows Removed by Filter')::int, 0) > 30 THEN
    RAISE EXCEPTION 'a página com cursor descartou linhas demais (devia começar no cursor): %', v_plano;
  END IF;
  RAISE NOTICE 'plano da página com cursor (60.000 comandas): %', v_plano;

  -- o cursor percorre as 60.000 sem repetir nem pular
  v_cur_t := NULL;
  LOOP
    WITH pagina AS (
      SELECT id, closed_at
        FROM public.comandas
       WHERE shop_id = v_loja AND status = 'closed'
         AND closed_at >= v_ini AND closed_at < v_fim
         AND (v_cur_t IS NULL OR (closed_at >= v_cur_t
              AND (closed_at > v_cur_t OR (closed_at = v_cur_t AND id > v_cur_id))))
       ORDER BY closed_at, id
       LIMIT 1000
    )
    SELECT count(*),
           (SELECT closed_at FROM pagina ORDER BY closed_at DESC, id DESC LIMIT 1),
           (SELECT id FROM pagina ORDER BY closed_at DESC, id DESC LIMIT 1)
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

  RAISE NOTICE 'índice de comandas por cursor OK (% comandas em % páginas)', v_lidas, v_paginas;
END $$;

ROLLBACK;
