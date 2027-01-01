-- Pós-voo da 20261124003730 (busca de usuários da plataforma). SOMENTE LEITURA: acusa com erro se a
-- função faltar, se alguém além do servidor puder executá-la ou se ela perder o SECURITY DEFINER com
-- search_path fixo.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/usuarios-da-plataforma.sql
BEGIN;

DO $$
DECLARE
  v_f regprocedure := to_regprocedure('public.brizu_usuarios_da_plataforma(text,text,integer,integer)');
BEGIN
  IF v_f IS NULL THEN
    RAISE EXCEPTION 'falta public.brizu_usuarios_da_plataforma';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     WHERE p.oid = v_f AND a.privilege_type = 'EXECUTE'
       AND (a.grantee = 0 OR a.grantee IN ('anon'::regrole, 'authenticated'::regrole))
  ) THEN
    RAISE EXCEPTION 'busca de usuários aberta a quem não é o servidor';
  END IF;
  IF NOT has_function_privilege('service_role', v_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'o servidor não executa a busca de usuários';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = v_f AND p.prosecdef AND 'search_path=pg_catalog' = ANY (p.proconfig)
  ) THEN
    RAISE EXCEPTION 'busca de usuários sem SECURITY DEFINER com search_path fixo';
  END IF;
  RAISE NOTICE 'ok: busca de usuários da plataforma';
END $$;

ROLLBACK;
