-- Remove do banco LOCAL o que a fixture da D8 criou
-- (tests/e2e/fixtures/homologacao-experiencia.sql), pelos IDs fixos e5d00000-…,
-- numa transação só:
--   - a loja VAZIA e a dona dela: toda tabela de public e private com shop_id ou
--     tenant_id perde as linhas dessa loja, em passadas (a ordem das chaves
--     estrangeiras se resolve sozinha; passadas esgotadas abortam tudo); depois a
--     loja e a conta;
--   - os acréscimos na loja da 15a (clientes, conversas, mensagens, lançamentos e
--     categorias com ID e5d00000-…): toda tabela de public e private com id uuid
--     e shop_id/tenant_id perde as linhas desses IDs naquela loja, em passadas;
-- e confere que nada sobrou. Qualquer erro desfaz a transação inteira e o
-- executor avisa alto. Idempotente: sem nada da D8 no banco, não faz nada. O
-- executor a roda ANTES da fixture (rodar duas vezes não quebra) e no fim, depois
-- da remoção da 15a.
--
-- Com o token da execução (e2e_dono), só remove a loja vazia dessa execução (e os
-- acréscimos só se a loja da 15a no banco também for dela).
--   psql -v e2e_dono=<token> -f scripts/e2e/remover-homologacao-experiencia.sql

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
  v_loja uuid := 'e5d00000-0000-4000-8000-0000000000a0';
  v_loja_15a uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_dono text := current_setting('brizu.e2e_dono');
  t record;
  v_passada int;
  v_pendente boolean;
  v_sobra bigint;
  v_onde text := '';
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') <> 'e2e-homologacao-vazia' OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE id = v_dona AND coalesce(email, '') <> 'e2e-homolog-vazia@example.test')
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id = v_dona AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = v_dona AND shop_id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora da D8 com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    -- com a loja vazia, ela tem de ser desta execução (o token no nome); a loja da
    -- 15a, se ainda estiver no banco, também (os acréscimos ficam nela)
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name LIKE '% ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados da D8 são de outra execução; remova à mão sem o token';
    END IF;
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja_15a)
       AND NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja_15a AND name LIKE '% ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: a loja da 15a é de outra execução; remova à mão sem o token';
    END IF;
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

  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id = v_dona;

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
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_dona) THEN
    v_onde := v_onde || ' auth.users';
  END IF;
  IF v_onde <> '' THEN
    RAISE EXCEPTION 'sobrou dado da D8:%', v_onde;
  END IF;
  RAISE NOTICE 'dados da D8 removidos (ou nenhum havia)';
END $remover$;
COMMIT;
RESET brizu.e2e_dono;
