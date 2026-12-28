-- Remove do banco LOCAL o que a fixture das capturas da homologação criou
-- (tests/e2e/fixtures/homologacao-capturas.sql), pelos IDs fixos e5c00000-…, numa
-- transação só. Os gatilhos dos atendimentos gravam em várias tabelas (eventos,
-- confiabilidade, conclusão): a limpeza varre TODA tabela de public e private com
-- shop_id ou tenant_id e apaga as linhas desta loja, em passadas (a ordem das
-- chaves estrangeiras se resolve sozinha; passadas esgotadas abortam tudo), apaga
-- a loja e as duas contas e confere que nada desta loja sobrou em nenhuma dessas
-- tabelas. Qualquer erro desfaz a transação inteira e o executor avisa alto.
--
-- Com o token da execução (e2e_dono), só remove a loja dessa execução: a do ID fixo
-- com slug = 'e2e-homologacao-capturas-<token>' E source_url =
-- 'https://e2e.exemplo.test/capturas/<token>', os dois por igualdade exata. A
-- loja fica travada (FOR UPDATE) e o DELETE repete dona, slug e source_url e conta as
-- linhas: se não apagar exatamente a loja que havia (uma, ou nenhuma quando não
-- havia), aborta e nada sai. Com o token e contas da fixture SEM a loja, recusa (não
-- há como provar que são desta execução).
--   psql -v e2e_dono=<token> -f scripts/e2e/remover-homologacao-capturas.sql
-- Sem o token (limpeza à mão), remove a loja do ID fixo se o slug for o das capturas
-- (o de hoje, com token, ou o antigo, sem), e as contas da fixture que sobraram sem
-- loja. Nos dois modos, conta da fixture ligada a outra loja faz recusar.
-- Prova: tests/sql/remover-homologacao-capturas.sh.

\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null

BEGIN;
DO $remover$
DECLARE
  v_dona uuid := 'e5c00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e5c00000-0000-4000-8000-0000000000d2';
  v_loja uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_dono text := current_setting('brizu.e2e_dono');
  t record;
  v_passada int;
  v_pendente boolean;
  v_sobra bigint;
  v_onde text := '';
  v_tinha_loja boolean;
  v_apagadas bigint;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- a loja fica travada do começo ao fim: dona, slug e source_url não mudam entre
  -- as guardas e o DELETE
  PERFORM 1 FROM public.shops WHERE id = v_loja FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') !~ '^e2e-homologacao-capturas(-[0-9a-f]{12})?$'
                     OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE (id = v_dona AND coalesce(email, '') <> 'e2e-homolog-dona@exemplo.test')
                    OR (id = v_recepcao AND coalesce(email, '') <> 'e2e-homolog-recepcao@exemplo.test'))
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id IN (v_dona, v_recepcao) AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members
                 WHERE user_id IN (v_dona, v_recepcao) AND shop_id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora das capturas da homologação com estes IDs';
  END IF;
  -- as contas saem no fim, e várias FKs para auth.users são ON DELETE SET NULL
  -- (professionals.user_id, clients.user_id, ...): um vínculo delas com OUTRA loja
  -- seria desfeito em silêncio. Toda FK de uma coluna para auth.users(id), em tabela
  -- de public/private com shop_id ou tenant_id, não pode apontar para estas contas
  -- fora desta loja.
  FOR t IN
    SELECT n.nspname AS esquema, c.relname AS tabela, a.attname AS coluna, l.attname AS loja
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      JOIN pg_attribute l ON l.attrelid = k.conrelid AND l.attname IN ('shop_id', 'tenant_id')
                         AND NOT l.attisdropped
     WHERE k.contype = 'f' AND k.confrelid = 'auth.users'::regclass
       AND array_length(k.conkey, 1) = 1
       AND n.nspname IN ('public', 'private')
       AND NOT (n.nspname = 'public' AND c.relname = 'shops')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE %I IN ($1, $2) AND %I IS DISTINCT FROM $3',
                   t.esquema, t.tabela, t.coluna, t.loja)
      INTO v_sobra USING v_dona, v_recepcao, v_loja;
    IF v_sobra > 0 THEN
      RAISE EXCEPTION 'recusado: há dado fora das capturas da homologação com estes IDs (%.%.%)',
        t.esquema, t.tabela, t.coluna;
    END IF;
  END LOOP;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao)) THEN
      RAISE NOTICE 'nada das capturas da homologação no banco: nada a remover';
      RETURN;
    END IF;
    -- sem a loja não há como provar que as contas são desta execução: recusa, e a
    -- sobra sai pela limpeza à mão, sem o token (a fixture cria loja e contas num
    -- bloco só, então isso só acontece com mexida manual). Com a loja, ela tem de
    -- ser desta execução: slug E source_url com o token, por igualdade exata.
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja) THEN
      RAISE EXCEPTION 'recusado: há contas das capturas sem a loja; remova à mão sem o token';
    END IF;
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM public.shops
                        WHERE id = v_loja
                          AND slug = 'e2e-homologacao-capturas-' || v_dono
                          AND source_url = 'https://e2e.exemplo.test/capturas/' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados das capturas são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  v_tinha_loja := EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja);

  -- o aceite dos termos é prova e nem o dono do banco o apaga: o gatilho recusa. Aqui, já conferidas as
  -- marcas de banco local, o ID fixo, o slug e a dona, a trava sai só para as contas da
  -- fixture e volta na mesma transação (quem mais grava aceite espera; erro devolve tudo). O aceite
  -- de outra pessoa por esta loja não sai: a remoção recusa logo abaixo
  IF EXISTS (SELECT 1 FROM private.brizu_termos_aceites
              WHERE user_id = ANY (ARRAY[v_dona, v_recepcao]) AND (shop_id IS NULL OR shop_id = v_loja)) THEN
    ALTER TABLE private.brizu_termos_aceites DISABLE TRIGGER brizu_termos_nao_mudam;
    DELETE FROM private.brizu_termos_aceites
     WHERE user_id = ANY (ARRAY[v_dona, v_recepcao]) AND (shop_id IS NULL OR shop_id = v_loja);
    ALTER TABLE private.brizu_termos_aceites ENABLE TRIGGER brizu_termos_nao_mudam;
  END IF;

  -- as linhas desta loja em toda tabela com shop_id/tenant_id, em passadas
  FOR v_passada IN 1 .. 8 LOOP
    v_pendente := false;
    FOR t IN
      SELECT c.table_schema, c.table_name, c.column_name
        FROM information_schema.columns c
        JOIN information_schema.tables tb
          ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
       WHERE c.table_schema IN ('public', 'private')
         AND c.column_name IN ('shop_id', 'tenant_id')
         AND c.data_type = 'uuid'
         AND tb.table_type = 'BASE TABLE'
         AND NOT (c.table_schema = 'public' AND c.table_name = 'shops')
    LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I.%I WHERE %I = $1', t.table_schema, t.table_name, t.column_name)
          USING v_loja;
      EXCEPTION
        WHEN foreign_key_violation OR insufficient_privilege OR raise_exception THEN
          v_pendente := true;
      END;
    END LOOP;
    EXIT WHEN NOT v_pendente;
  END LOOP;
  -- passadas esgotadas com linha presa: aborta (a transação inteira volta atrás)
  IF v_pendente THEN
    RAISE EXCEPTION 'recusado: linhas desta loja não saíram em 8 passadas; nada foi removido';
  END IF;

  -- a loja sai com as mesmas condições conferidas acima, repetidas no próprio
  -- DELETE; a contagem tem de ser a loja que havia (1) ou nenhuma (0)
  DELETE FROM public.shops
   WHERE id = v_loja
     AND owner_id = v_dona
     AND slug ~ '^e2e-homologacao-capturas(-[0-9a-f]{12})?$'
     AND (v_dono = ''
          OR (slug = 'e2e-homologacao-capturas-' || v_dono
              AND source_url = 'https://e2e.exemplo.test/capturas/' || v_dono));
  GET DIAGNOSTICS v_apagadas = ROW_COUNT;
  IF v_apagadas <> (CASE WHEN v_tinha_loja THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'recusado: a remoção da loja apagou % linha(s), esperava %; nada foi removido',
      v_apagadas, CASE WHEN v_tinha_loja THEN 1 ELSE 0 END;
  END IF;
  DELETE FROM auth.users WHERE id IN (v_dona, v_recepcao);

  -- nada desta loja em nenhuma tabela com shop_id/tenant_id, nem a loja e as contas
  FOR t IN
    SELECT c.table_schema, c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables tb
        ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
     WHERE c.table_schema IN ('public', 'private')
       AND c.column_name IN ('shop_id', 'tenant_id')
       AND c.data_type = 'uuid'
       AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE %I = $1', t.table_schema, t.table_name, t.column_name)
      INTO v_sobra USING v_loja;
    IF v_sobra > 0 THEN
      v_onde := v_onde || format(' %s.%s(%s)', t.table_schema, t.table_name, v_sobra);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao)) THEN
    v_onde := v_onde || ' auth.users';
  END IF;
  IF v_onde <> '' THEN
    RAISE EXCEPTION 'sobrou dado das capturas da homologação:%', v_onde;
  END IF;
  RAISE NOTICE 'dados das capturas da homologação removidos';
END $remover$;
COMMIT;
RESET brizu.e2e_dono;
