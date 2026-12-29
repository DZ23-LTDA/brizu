-- Função do banco que lê uma coluna apagada só quebra quando alguém a chama, e às vezes nem isso: o bloco que falha some da tela. O
-- tests/unit/db-colunas-existem.test.ts só lê o código do app; aqui se confere o corpo de todas as funções.
-- Fora da conferência: gatilhos (a mesma função serve tabelas diferentes, e NEW muda de forma), o que é montado com EXECUTE e, em plpgsql,
-- tabela que não existe (pode ser temporária, criada pela própria função): lá só a coluna é cobrada.
BEGIN;
SET LOCAL check_function_bodies = on;
CREATE SCHEMA conferencia;
CREATE EXTENSION plpgsql_check SCHEMA conferencia;

DO $$
DECLARE
  v_total integer := 0;
  v_quebradas text[] := '{}';
  r record;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS funcao, l.lanname
      FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
     WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
       AND l.lanname IN ('plpgsql', 'sql') AND p.prorettype <> 'trigger'::regtype
       -- lê uma tabela que nunca existiu aqui (Asaas) e ninguém a chama
       AND p.oid <> 'public.has_active_plan_any(uuid,text)'::regprocedure
  LOOP
    v_total := v_total + 1;
    IF r.lanname = 'plpgsql' THEN
      v_quebradas := v_quebradas || ARRAY(
        SELECT r.funcao || ' linha ' || c.lineno || ': ' || c.message
          FROM conferencia.plpgsql_check_function_tb(r.oid, fatal_errors := false, other_warnings := false, extra_warnings := false,
                 performance_warnings := false) AS c
         WHERE c.level = 'error' AND c.sqlstate = '42703');
    ELSE
      -- a função em SQL é conferida inteira pelo banco ao ser recriada
      BEGIN
        EXECUTE pg_get_functiondef(r.oid);
      EXCEPTION WHEN undefined_column OR undefined_table THEN
        v_quebradas := v_quebradas || (r.funcao || ': ' || SQLERRM);
      END;
    END IF;
  END LOOP;
  IF v_total < 500 THEN
    RAISE EXCEPTION 'FALHOU: só % funções conferidas', v_total;
  END IF;
  IF v_quebradas <> '{}' THEN
    RAISE EXCEPTION 'FALHOU: função lê coluna que não existe: %', array_to_string(v_quebradas, ' | ');
  END IF;
  RAISE NOTICE 'ok: % funções só leem colunas que existem', v_total;
END $$;

-- contraprova: a conferência enxerga a falha nas duas linguagens
SET LOCAL check_function_bodies = off;
CREATE FUNCTION public.brizu_prova_coluna_apagada() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM s.coluna_que_nao_existe FROM public.shops AS s; END $$;
CREATE FUNCTION public.brizu_prova_coluna_apagada_sql() RETURNS bigint LANGUAGE sql AS $$ SELECT count(s.coluna_que_nao_existe) FROM public.shops AS s $$;
SET LOCAL check_function_bodies = on;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM conferencia.plpgsql_check_function_tb('public.brizu_prova_coluna_apagada()'::regprocedure, fatal_errors := false) AS c
                  WHERE c.sqlstate = '42703') THEN
    RAISE EXCEPTION 'FALHOU: a conferência não viu a coluna que não existe';
  END IF;
  BEGIN
    EXECUTE pg_get_functiondef('public.brizu_prova_coluna_apagada_sql()'::regprocedure);
    RAISE EXCEPTION 'FALHOU: recriar a função em SQL não acusou a coluna que não existe';
  EXCEPTION WHEN undefined_column THEN NULL;
  END;
END $$;
ROLLBACK;
