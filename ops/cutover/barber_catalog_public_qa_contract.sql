-- Manual Cloud QA repair for the Barber public catalog.
-- Do not run until the QA snapshot/export has been restored in isolation.
-- The hashes pin the reviewed QA definitions observed on 2026-09-30.
-- This script intentionally grants no access to the underlying tables or
-- the unscoped barber_catalog_profiles view.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  scoped_oid oid := to_regclass('public.barber_catalog_profiles_scoped');
  base_oid oid := to_regclass('public.barber_catalog_profiles');
  search_oid oid := to_regprocedure(
    'public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)'
  );
BEGIN
  IF scoped_oid IS NULL OR base_oid IS NULL OR search_oid IS NULL THEN
    RAISE EXCEPTION 'barber_catalog_object_missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = scoped_oid AND relkind = 'v'
      AND 'security_barrier=true' = ANY(coalesce(reloptions, ARRAY[]::text[]))
  ) THEN
    RAISE EXCEPTION 'barber_catalog_scoped_view_not_barrier';
  END IF;

  IF md5(pg_get_viewdef(base_oid, true)) <> 'e92bca342d0d6d4d70484a5f2ff34e6f'
     OR md5(pg_get_viewdef(scoped_oid, true)) <> 'c42e526d0d3b29a95b70ababc56d4efb'
     OR md5(pg_get_functiondef(search_oid)) <> '5269149ac639ec620960494875d7af60'
  THEN
    RAISE EXCEPTION 'barber_catalog_definition_changed_review_again';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = search_oid AND (NOT prosecdef OR provolatile <> 's')
  ) THEN
    RAISE EXCEPTION 'barber_catalog_search_contract_changed';
  END IF;
END;
$preflight$;

REVOKE ALL ON TABLE public.barber_catalog_profiles
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.barber_catalog_profiles_scoped
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.barber_catalog_profiles_scoped
  TO anon, authenticated;

REVOKE ALL ON FUNCTION public.search_barber_catalog(
  text,text,text,text,text,boolean,integer,integer
) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.search_barber_catalog(
  text,text,text,text,text,boolean,integer,integer
) SET search_path = pg_catalog, pg_temp;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog(
  text,text,text,text,text,boolean,integer,integer
) TO anon, authenticated;

DO $verify$
BEGIN
  IF has_table_privilege('anon', 'public.barber_catalog_profiles', 'SELECT')
     OR has_table_privilege('authenticated', 'public.barber_catalog_profiles', 'SELECT')
     OR NOT has_table_privilege('anon', 'public.barber_catalog_profiles_scoped', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.barber_catalog_profiles_scoped', 'SELECT')
     OR NOT has_function_privilege(
       'anon',
       'public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'authenticated',
       'public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)',
       'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'barber_catalog_acl_postcheck_failed';
  END IF;
END;
$verify$;

COMMIT;

-- Forward rollback after a failed QA functional test (separate transaction):
-- REVOKE SELECT ON TABLE public.barber_catalog_profiles_scoped FROM anon, authenticated;
-- REVOKE EXECUTE ON FUNCTION public.search_barber_catalog(
--   text,text,text,text,text,boolean,integer,integer
-- ) FROM anon, authenticated;
-- Keep the narrower search_path and removal of unrelated view privileges.
