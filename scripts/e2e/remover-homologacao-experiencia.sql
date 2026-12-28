-- Remove do banco LOCAL o que as fixtures da D8 e do PH-10 criaram
-- (tests/e2e/fixtures/homologacao-experiencia.sql e homologacao-papeis.sql), pelos
-- IDs fixos e5d00000-…, numa transação só:
--   - a loja VAZIA e a dona dela: toda tabela de public e private com shop_id ou
--     tenant_id perde as linhas dessa loja, em passadas (a ordem das chaves
--     estrangeiras se resolve sozinha; passadas esgotadas abortam tudo); depois a
--     loja e a conta;
--   - os acréscimos na loja da 15a (clientes, conversas, mensagens, lançamentos,
--     categorias, fidelidade e a comanda com ID e5d00000-…): toda tabela de public e
--     private com id uuid e shop_id/tenant_id perde as linhas desses IDs naquela
--     loja, em passadas;
--   - as quatro contas dos papéis do PH-10 (profissional e cliente da loja vazia e
--     da 15a): saem com a conta, e as chaves estrangeiras levam o vínculo de membro
--     (CASCADE) e soltam o profissional e o cadastro de cliente (SET NULL);
-- e confere que nada sobrou. Qualquer erro desfaz a transação inteira e o
-- executor avisa alto. Idempotente: sem nada da D8 no banco, não faz nada. O
-- executor a roda ANTES da fixture (rodar duas vezes não quebra) e no fim, depois
-- da remoção da 15a.
--
-- Com o token da execução (e2e_dono), só remove a loja vazia dessa execução: a do
-- ID fixo com slug = 'e2e-homologacao-vazia-<token>' E source_url =
-- 'https://e2e.exemplo.test/vazia/<token>', os dois por igualdade exata (e os
-- acréscimos só se a loja da 15a no banco também for dela, pela marca dela). As duas
-- lojas ficam travadas (FOR UPDATE); o DELETE da loja vazia repete dona, slug e
-- source_url e conta as linhas: se não apagar exatamente a loja que havia, aborta e
-- nada sai. Com o token e a conta da dona SEM a loja, recusa.
--   psql -v e2e_dono=<token> -f scripts/e2e/remover-homologacao-experiencia.sql
-- Sem o token (limpeza à mão), remove a loja vazia do ID fixo se o slug for o dela
-- (o de hoje, com token, ou o antigo, sem). Nos dois modos, a conta da dona ligada a
-- outra loja (qualquer FK para auth.users em tabela com shop_id/tenant_id) faz recusar.
-- Prova: tests/sql/remover-homologacao-experiencia.sh.

\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null

BEGIN;
DO $remover$
DECLARE
  v_dona uuid := 'e5d00000-0000-4000-8000-0000000000d1';
  -- v_loja é a loja VAZIA da D8 e v_loja_15a a das capturas: as duas com nome
  -- limpo e o token no slug e no source_url
  v_loja uuid := 'e5d00000-0000-4000-8000-0000000000a0';
  v_loja_15a uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  -- as contas do PH-10, com o e-mail de cada uma
  v_prof_vazia uuid := 'e5d00000-0000-4000-8000-0000000000d2';
  v_cliente_vazio uuid := 'e5d00000-0000-4000-8000-0000000000d3';
  v_prof_15a uuid := 'e5d00000-0000-4000-8000-0000000000d4';
  v_cliente_15a uuid := 'e5d00000-0000-4000-8000-0000000000d5';
  -- a dona da loja vazia e as quatro do PH-10: saem todas no fim
  v_contas uuid[] := ARRAY[v_dona, v_prof_vazia, v_cliente_vazio, v_prof_15a, v_cliente_15a];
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
  -- as duas lojas ficam travadas do começo ao fim: dona, slug e source_url não
  -- mudam entre as guardas e os DELETEs
  PERFORM 1 FROM public.shops WHERE id IN (v_loja, v_loja_15a) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') !~ '^e2e-homologacao-vazia(-[0-9a-f]{12})?$'
                     OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE id = v_dona AND coalesce(email, '') <> 'e2e-homolog-vazia@example.test')
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id = v_dona AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = v_dona AND shop_id <> v_loja)
     -- cada conta do PH-10 com o e-mail dela, sem loja própria e só com o vínculo
     -- que a fixture cria (o profissional da loja vazia nela, o da 15a na 15a, os
     -- clientes em nenhuma)
     OR EXISTS (SELECT 1 FROM auth.users u
                  JOIN (VALUES (v_prof_vazia, 'e2e-homolog-prof-vazia@example.test'),
                               (v_cliente_vazio, 'e2e-homolog-cliente-vazio@example.test'),
                               (v_prof_15a, 'e2e-homolog-prof@example.test'),
                               (v_cliente_15a, 'e2e-homolog-cliente@example.test')) AS c(id, email)
                    ON c.id = u.id
                 WHERE coalesce(u.email, '') <> c.email)
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE owner_id IN (v_prof_vazia, v_cliente_vazio, v_prof_15a, v_cliente_15a))
     OR EXISTS (SELECT 1 FROM public.shop_members
                 WHERE (user_id = v_prof_vazia AND shop_id <> v_loja)
                    OR (user_id = v_prof_15a AND shop_id <> v_loja_15a)
                    OR user_id IN (v_cliente_vazio, v_cliente_15a)) THEN
    RAISE EXCEPTION 'recusado: há dado fora da D8 com estes IDs';
  END IF;
  -- as contas saem no fim, e várias FKs para auth.users são ON DELETE SET NULL
  -- (clients.user_id, ...): um vínculo delas com OUTRA loja seria desfeito em
  -- silêncio. Toda FK de uma coluna para auth.users(id), em tabela de
  -- public/private com shop_id ou tenant_id, só pode apontar para a dona e as
  -- contas da loja vazia dentro da loja vazia, e para as contas da 15a dentro da
  -- 15a.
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
    EXECUTE format('SELECT count(*) FROM %I.%I
                     WHERE %3$I = ANY ($1)
                       AND NOT ((%3$I = ANY ($2) AND %4$I IS NOT DISTINCT FROM $3)
                             OR (%3$I = ANY ($4) AND %4$I IS NOT DISTINCT FROM $5))',
                   t.esquema, t.tabela, t.coluna, t.loja)
      INTO v_sobra
      USING v_contas, ARRAY[v_dona, v_prof_vazia, v_cliente_vazio], v_loja,
            ARRAY[v_prof_15a, v_cliente_15a], v_loja_15a;
    IF v_sobra > 0 THEN
      RAISE EXCEPTION 'recusado: há dado fora da D8 com estes IDs (%.%.%)',
        t.esquema, t.tabela, t.coluna;
    END IF;
  END LOOP;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    -- contas da D8 ou do PH-10 sem a loja vazia: não há como provar que são desta
    -- execução (as fixtures exigem a loja); recusa, e a sobra sai sem o token
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_contas)) THEN
      RAISE EXCEPTION 'recusado: há a conta da D8 sem a loja vazia; remova à mão sem o token';
    END IF;
    -- com a loja vazia, ela tem de ser desta execução; a loja da 15a, se ainda
    -- estiver no banco, também (os acréscimos ficam nela). As duas pela marca de
    -- dono: slug e source_url com o token, por igualdade exata
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM public.shops
                        WHERE id = v_loja
                          AND slug = 'e2e-homologacao-vazia-' || v_dono
                          AND source_url = 'https://e2e.exemplo.test/vazia/' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados da D8 são de outra execução; remova à mão sem o token';
    END IF;
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja_15a)
       AND NOT EXISTS (SELECT 1 FROM public.shops
                        WHERE id = v_loja_15a
                          AND slug = 'e2e-homologacao-capturas-' || v_dono
                          AND source_url = 'https://e2e.exemplo.test/capturas/' || v_dono) THEN
      RAISE EXCEPTION 'recusado: a loja da 15a é de outra execução; remova à mão sem o token';
    END IF;
  END IF;

  v_tinha_loja := EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja);

  -- o aceite dos termos é prova e nem o dono do banco o apaga: o gatilho recusa. Aqui, já conferidas as
  -- marcas de banco local, o ID fixo, o slug e a dona, a trava sai só para as contas da
  -- fixture e volta na mesma transação (quem mais grava aceite espera; erro devolve tudo). O aceite
  -- de outra pessoa por esta loja não sai: a remoção recusa logo abaixo
  IF EXISTS (SELECT 1 FROM private.brizu_termos_aceites
              WHERE user_id = ANY (v_contas) AND (shop_id IS NULL OR shop_id = v_loja)) THEN
    ALTER TABLE private.brizu_termos_aceites DISABLE TRIGGER brizu_termos_nao_mudam;
    DELETE FROM private.brizu_termos_aceites
     WHERE user_id = ANY (v_contas) AND (shop_id IS NULL OR shop_id = v_loja);
    ALTER TABLE private.brizu_termos_aceites ENABLE TRIGGER brizu_termos_nao_mudam;
  END IF;

  -- as linhas da loja vazia em toda tabela com shop_id/tenant_id, e os acréscimos
  -- (IDs e5d00000-…) na loja da 15a, em passadas
  FOR v_passada IN 1 .. 8 LOOP
    v_pendente := false;
    FOR t IN
      SELECT c.table_schema, c.table_name, c.column_name,
             EXISTS (SELECT 1 FROM information_schema.columns i
                      WHERE i.table_schema = c.table_schema AND i.table_name = c.table_name
                        AND i.column_name = 'id' AND i.data_type = 'uuid') AS tem_id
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
        IF t.tem_id THEN
          EXECUTE format('DELETE FROM %I.%I WHERE %I = $1 AND id::text LIKE ''e5d00000-0000-4000-8000-%%''',
                         t.table_schema, t.table_name, t.column_name)
            USING v_loja_15a;
        END IF;
      EXCEPTION
        WHEN foreign_key_violation OR insufficient_privilege OR raise_exception THEN
          v_pendente := true;
      END;
    END LOOP;
    EXIT WHEN NOT v_pendente;
  END LOOP;
  IF v_pendente THEN
    RAISE EXCEPTION 'recusado: linhas da D8 não saíram em 8 passadas; nada foi removido';
  END IF;

  -- a loja vazia sai com as mesmas condições conferidas acima, repetidas no
  -- próprio DELETE; a contagem tem de ser a loja que havia (1) ou nenhuma (0)
  DELETE FROM public.shops
   WHERE id = v_loja
     AND owner_id = v_dona
     AND slug ~ '^e2e-homologacao-vazia(-[0-9a-f]{12})?$'
     AND (v_dono = ''
          OR (slug = 'e2e-homologacao-vazia-' || v_dono
              AND source_url = 'https://e2e.exemplo.test/vazia/' || v_dono));
  GET DIAGNOSTICS v_apagadas = ROW_COUNT;
  IF v_apagadas <> (CASE WHEN v_tinha_loja THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'recusado: a remoção da loja vazia apagou % linha(s), esperava %; nada foi removido',
      v_apagadas, CASE WHEN v_tinha_loja THEN 1 ELSE 0 END;
  END IF;
  -- as contas saem desligadas dos cadastros de cliente das duas lojas (o PH-10 liga
  -- o cliente da 15a a cadastros dela): sem isso, o gatilho
  -- brizu_lgpd_pedidos_ao_excluir_conta abriria um pedido de exclusão na loja e
  -- gravaria em public.platform_audit_log, que não tem shop_id e ficaria para trás.
  -- A guarda por FK acima já garantiu que não há vínculo delas fora dessas lojas.
  UPDATE public.clients SET auth_user_id = NULL
   WHERE auth_user_id = ANY (v_contas) AND shop_id IN (v_loja, v_loja_15a);
  UPDATE public.clients SET user_id = NULL
   WHERE user_id = ANY (v_contas) AND shop_id IN (v_loja, v_loja_15a);
  DELETE FROM auth.users WHERE id = ANY (v_contas);
  -- a entrada destas contas de teste na equipe também foi registrada (20261124003515)
  DELETE FROM public.platform_audit_log WHERE target_user_id = ANY (v_contas) AND action LIKE 'equipe.%';

  -- nada da loja vazia nem dos acréscimos em nenhuma dessas tabelas, nem a conta
  FOR t IN
    SELECT c.table_schema, c.table_name, c.column_name,
           EXISTS (SELECT 1 FROM information_schema.columns i
                    WHERE i.table_schema = c.table_schema AND i.table_name = c.table_name
                      AND i.column_name = 'id' AND i.data_type = 'uuid') AS tem_id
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
    IF v_sobra = 0 AND t.tem_id THEN
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE %I = $1 AND id::text LIKE ''e5d00000-0000-4000-8000-%%''',
                     t.table_schema, t.table_name, t.column_name)
        INTO v_sobra USING v_loja_15a;
    END IF;
    IF v_sobra > 0 THEN
      v_onde := v_onde || format(' %s.%s(%s)', t.table_schema, t.table_name, v_sobra);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_contas)) THEN
    v_onde := v_onde || ' auth.users';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = ANY (v_contas))
     OR EXISTS (SELECT 1 FROM public.professionals WHERE user_id = ANY (v_contas))
     OR EXISTS (SELECT 1 FROM public.clients WHERE auth_user_id = ANY (v_contas)) THEN
    v_onde := v_onde || ' vínculos das contas do PH-10';
  END IF;
  IF v_onde <> '' THEN
    RAISE EXCEPTION 'sobrou dado da D8:%', v_onde;
  END IF;
  RAISE NOTICE 'dados da D8 removidos (ou nenhum havia)';
END $remover$;
COMMIT;
RESET brizu.e2e_dono;
