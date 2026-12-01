-- Gera scripts/cutover/reconciliar-acl-funcoes.sql a partir de um banco com
-- TODAS as migrações aplicadas (o Supabase local). O roteiro gerado espelha o
-- EXECUTE de cada rotina de public que não é de extensão (funções e
-- procedimentos) e o privilégio padrão de funções do papel postgres:
--   * tira o EXECUTE de qualquer papel que não seja o dono (PUBLIC, anon,
--     authenticated, service_role e qualquer outro que um banco antigo traga);
--   * devolve exatamente a quem o banco migrado dá;
--   * alinha ALTER DEFAULT PRIVILEGES do postgres em public ao das migrações e,
--     no fim, confere o privilégio padrão do postgres (global e em public; os
--     esquemas da plataforma Supabase ficam de fora): se divergir, desfaz tudo.
-- Rodar o roteiro depois das migrações não muda nada; num banco antigo com
-- grants a mais, deixa-o igual às migrações.
--
-- O roteiro gerado é uma transação só (BEGIN/COMMIT dentro dele, com
-- ON_ERROR_STOP) e começa conferindo que os papéis anon, authenticated e
-- service_role existem: se faltar algum, falha antes de mudar qualquer coisa.
-- WITH GRANT OPTION não é reproduzido (as migrações não usam; se passarem a
-- usar, a prova acusa).
--
-- Uso (do diretório do projeto):
--   docker exec -i brizu-supabase-db psql -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 \
--     < scripts/cutover/gerar-reconciliar-acl-funcoes.sql > scripts/cutover/reconciliar-acl-funcoes.sql
-- Depois de mudar o EXECUTE de uma rotina numa migração, regere e rode a prova
-- tests/sql/acl-corte-espelha-migracoes.sh (ela falha se o roteiro e as
-- migrações divergirem).
\pset footer off
SET search_path = pg_catalog;

WITH rotinas AS (
  SELECT p.oid, p.oid::regprocedure::text AS assinatura, p.proowner, p.proacl
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
),
quem AS (
  SELECT r.assinatura,
         string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                    ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END) AS papeis
    FROM rotinas r, aclexplode(coalesce(r.proacl, acldefault('f', r.proowner))) a
   WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> r.proowner
   GROUP BY r.assinatura
),
-- privilégio padrão de funções do postgres no banco migrado
padrao_publico AS (
  SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                    ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END) AS papeis
    FROM pg_default_acl d, aclexplode(d.defaclacl) a
   WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'f'
     AND d.defaclnamespace = 'public'::regnamespace
     AND a.privilege_type = 'EXECUTE'
),
-- o banco migrado tem privilégio padrão GLOBAL de funções do postgres?
sem_padrao_global AS (
  SELECT NOT EXISTS (SELECT 1 FROM pg_default_acl d
                      WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'f'
                        AND d.defaclnamespace = 0) AS ok
),
padrao_esperado AS (
  SELECT coalesce(string_agg(coalesce(d.defaclnamespace::regnamespace::text, '(global)') || '=' || d.defaclacl::text,
                             ' ' ORDER BY coalesce(d.defaclnamespace::regnamespace::text, '(global)')), '') AS texto
    FROM pg_default_acl d
   WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'f'
     AND (d.defaclnamespace = 0 OR d.defaclnamespace = 'public'::regnamespace)
),
linhas AS (
  SELECT 0 AS ordem, '' AS assinatura, t.n::int AS sub, t.x AS linha
    FROM unnest(ARRAY[
      '-- GERADO por scripts/cutover/gerar-reconciliar-acl-funcoes.sql a partir do banco com',
      '-- todas as migrações aplicadas. NÃO edite à mão: mude a migração e regere.',
      '-- Espelha o EXECUTE das rotinas de public (sem as de extensão) e o privilégio',
      '-- padrão de funções do postgres. Rodar depois das migrações não muda nada',
      '-- (prova: tests/sql/acl-corte-espelha-migracoes.sh).',
      '-- Uma transação só; falha antes de mudar algo se faltar papel.',
      '\set ON_ERROR_STOP on',
      'BEGIN;',
      'SET LOCAL search_path = pg_catalog;',
      'DO $papeis$',
      'BEGIN',
      '  IF to_regrole(''anon'') IS NULL OR to_regrole(''authenticated'') IS NULL OR to_regrole(''service_role'') IS NULL THEN',
      '    RAISE EXCEPTION ''reconciliar-acl-funcoes: faltam os papéis anon, authenticated ou service_role; nada foi alterado'';',
      '  END IF;',
      'END $papeis$;',
      '-- tira o EXECUTE de TODO papel (fora o dono) em TODA rotina de public do banco alvo,',
      '-- inclusive as que só existam nele; depois, as linhas abaixo devolvem o das migrações',
      'DO $limpa$',
      'DECLARE r record;',
      'BEGIN',
      '  FOR r IN',
      '    SELECT DISTINCT p.oid::regprocedure AS rotina, a.grantee',
      '      FROM pg_proc p',
      '      JOIN pg_namespace n ON n.oid = p.pronamespace,',
      '           aclexplode(coalesce(p.proacl, acldefault(''f'', p.proowner))) a',
      '     WHERE n.nspname = ''public''',
      '       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = ''pg_proc''::regclass AND d.objid = p.oid AND d.deptype = ''e'')',
      '       AND a.privilege_type = ''EXECUTE'' AND a.grantee <> p.proowner',
      '  LOOP',
      '    IF r.grantee = 0 THEN',
      '      EXECUTE format(''REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC'', r.rotina);',
      '    ELSE',
      '      EXECUTE format(''REVOKE EXECUTE ON ROUTINE %s FROM %I'', r.rotina, pg_get_userbyid(r.grantee));',
      '      IF r.grantee NOT IN (''anon''::regrole, ''authenticated''::regrole, ''service_role''::regrole) THEN',
      '        RAISE NOTICE ''reconciliar-acl-funcoes: EXECUTE de % tirado de %'', r.rotina, pg_get_userbyid(r.grantee);',
      '      END IF;',
      '    END IF;',
      '  END LOOP;',
      'END $limpa$;'
    ]) WITH ORDINALITY AS t(x, n)
  UNION ALL
  SELECT 1, r.assinatura, 1,
         format('REVOKE EXECUTE ON ROUTINE public.%s FROM PUBLIC, anon, authenticated, service_role;',
                regexp_replace(r.assinatura, '^public\.', ''))
    FROM rotinas r
  UNION ALL
  SELECT 1, q.assinatura, 2,
         format('GRANT EXECUTE ON ROUTINE public.%s TO %s;', regexp_replace(q.assinatura, '^public\.', ''), q.papeis)
    FROM quem q
  UNION ALL
  SELECT 2, '', 1, '-- privilégio padrão das funções novas do postgres em public: igual ao das migrações'
  UNION ALL
  SELECT 2, '', 10 + t.n::int, t.x
    FROM unnest(ARRAY[
      'DO $padrao_limpa$',
      'DECLARE r record;',
      'BEGIN',
      '  FOR r IN',
      '    SELECT DISTINCT a.grantee',
      '      FROM pg_default_acl d, aclexplode(d.defaclacl) a',
      '     WHERE d.defaclrole = ''postgres''::regrole AND d.defaclobjtype = ''f''',
      '       AND d.defaclnamespace = ''public''::regnamespace',
      '       AND a.privilege_type = ''EXECUTE'' AND a.grantee <> d.defaclrole',
      '  LOOP',
      '    IF r.grantee = 0 THEN',
      '      EXECUTE ''ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC'';',
      '    ELSE',
      '      EXECUTE format(''ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I'', pg_get_userbyid(r.grantee));',
      '    END IF;',
      '  END LOOP;',
      'END $padrao_limpa$;'
    ]) WITH ORDINALITY AS t(x, n)
  UNION ALL
  SELECT 2, '', 50 + t.n::int, t.x
    FROM sem_padrao_global spg,
         unnest(ARRAY[
      '-- padrão GLOBAL das funções do postgres: as migrações não têm (vale o do Postgres:',
      '-- dono e PUBLIC); um banco antigo com algo a mais volta a ele',
      'DO $padrao_global$',
      'DECLARE r record;',
      'BEGIN',
      '  FOR r IN',
      '    SELECT DISTINCT a.grantee',
      '      FROM pg_default_acl d, aclexplode(d.defaclacl) a',
      '     WHERE d.defaclrole = ''postgres''::regrole AND d.defaclobjtype = ''f'' AND d.defaclnamespace = 0',
      '       AND a.privilege_type = ''EXECUTE'' AND a.grantee <> d.defaclrole AND a.grantee <> 0',
      '  LOOP',
      '    EXECUTE format(''ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM %I'', pg_get_userbyid(r.grantee));',
      '  END LOOP;',
      '  IF EXISTS (SELECT 1 FROM pg_default_acl d',
      '              WHERE d.defaclrole = ''postgres''::regrole AND d.defaclobjtype = ''f'' AND d.defaclnamespace = 0) THEN',
      '    ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT EXECUTE ON FUNCTIONS TO PUBLIC;',
      '    ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT EXECUTE ON FUNCTIONS TO postgres;',
      '  END IF;',
      'END $padrao_global$;'
    ]) WITH ORDINALITY AS t(x, n)
   WHERE spg.ok
  UNION ALL
  SELECT 2, '', 100, format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %s;', pp.papeis)
    FROM padrao_publico pp WHERE pp.papeis IS NOT NULL
  UNION ALL
  SELECT 2, '', 200 + t.n::int, t.x
    FROM unnest(ARRAY[
      'DO $padrao$',
      'DECLARE atual text;',
      'BEGIN',
      '  SELECT coalesce(string_agg(coalesce(d.defaclnamespace::regnamespace::text, ''(global)'') || ''='' || d.defaclacl::text,',
      '                             '' '' ORDER BY coalesce(d.defaclnamespace::regnamespace::text, ''(global)'')), '''')',
      '    INTO atual',
      '    FROM pg_default_acl d',
      '   WHERE d.defaclrole = ''postgres''::regrole AND d.defaclobjtype = ''f''',
      '     AND (d.defaclnamespace = 0 OR d.defaclnamespace = ''public''::regnamespace);',
      format('  IF atual IS DISTINCT FROM %L THEN', (SELECT texto FROM padrao_esperado)),
      '    RAISE EXCEPTION ''reconciliar-acl-funcoes: privilégio padrão de funções do postgres (%) difere do das migrações; nada foi alterado'', atual;',
      '  END IF;',
      'END $padrao$;'
    ]) WITH ORDINALITY AS t(x, n)
  UNION ALL
  SELECT 3, '', 1, 'COMMIT;'
)
SELECT linha FROM linhas ORDER BY ordem, assinatura, sub;
