BEGIN;

-- Keep the deliberately narrow projections behind a schema that is not
-- exposed by PostgREST. The public API views can then use SECURITY INVOKER
-- without granting anonymous access to tenant-private base tables or columns.
CREATE SCHEMA IF NOT EXISTS dz23_public_projection;
REVOKE ALL ON SCHEMA dz23_public_projection FROM PUBLIC;
GRANT USAGE ON SCHEMA dz23_public_projection TO anon, authenticated, service_role;

DO $migration$
DECLARE
  view_name text;
  view_definition text;
  view_options text[];
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'public_services',
    'marketplace_shops',
    'marketplace_shop_stats',
    'blog_public_posts',
    'blog_public_categories',
    'barber_catalog_profiles_scoped',
    'public_professionals'
  ]
  LOOP
    IF to_regclass(format('public.%I', view_name)) IS NULL THEN
      CONTINUE;
    END IF;

    SELECT coalesce(relation.reloptions, ARRAY[]::text[])
      INTO view_options
      FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace
        ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname = 'public'
       AND relation.relname = view_name
       AND relation.relkind = 'v';

    -- Reapplying the migration must not clone the public wrapper back into
    -- the private projection and create a recursive view.
    IF NOT (view_options @> ARRAY['security_invoker=true']) THEN
      SELECT pg_catalog.pg_get_viewdef(format('public.%I', view_name)::regclass, true)
        INTO view_definition;

      EXECUTE format(
        'CREATE OR REPLACE VIEW dz23_public_projection.%I '
        'WITH (security_barrier = true) AS %s',
        view_name,
        view_definition
      );
    END IF;

    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE dz23_public_projection.%I '
      'FROM PUBLIC, anon, authenticated, service_role',
      view_name
    );
    EXECUTE format(
      'GRANT SELECT ON TABLE dz23_public_projection.%I '
      'TO anon, authenticated, service_role',
      view_name
    );

    EXECUTE format(
      'CREATE OR REPLACE VIEW public.%I '
      'WITH (security_invoker = true, security_barrier = true) '
      'AS SELECT * FROM dz23_public_projection.%I',
      view_name,
      view_name
    );
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE public.%I '
      'FROM PUBLIC, anon, authenticated, service_role',
      view_name
    );
    EXECUTE format(
      'GRANT SELECT ON TABLE public.%I TO anon, authenticated, service_role',
      view_name
    );
    EXECUTE format(
      'COMMENT ON VIEW public.%I IS %L',
      view_name,
      'SECURITY INVOKER API wrapper over the private, read-only DZ23 public projection.'
    );
  END LOOP;
END;
$migration$;

DO $assertions$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'public_services',
    'marketplace_shops',
    'marketplace_shop_stats',
    'blog_public_posts',
    'blog_public_categories',
    'barber_catalog_profiles_scoped',
    'public_professionals'
  ]
  LOOP
    IF to_regclass(format('public.%I', view_name)) IS NULL THEN
      CONTINUE;
    END IF;

    IF to_regclass(format('dz23_public_projection.%I', view_name)) IS NULL THEN
      RAISE EXCEPTION 'missing private projection: %', view_name;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace
        ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = view_name
        AND relation.relkind = 'v'
        AND coalesce(relation.reloptions, ARRAY[]::text[])
          @> ARRAY['security_invoker=true', 'security_barrier=true']
    ) THEN
      RAISE EXCEPTION 'public projection options mismatch: %', view_name;
    END IF;

    IF NOT has_table_privilege('anon', format('public.%I', view_name), 'SELECT')
       OR NOT has_table_privilege('authenticated', format('public.%I', view_name), 'SELECT')
       OR NOT has_table_privilege('service_role', format('public.%I', view_name), 'SELECT')
       OR has_table_privilege('anon', format('public.%I', view_name), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', format('public.%I', view_name), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN
      RAISE EXCEPTION 'public projection ACL mismatch: %', view_name;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.shops', 'SELECT')
     OR has_table_privilege('anon', 'public.services', 'SELECT')
     OR has_table_privilege('anon', 'public.professionals', 'SELECT')
  THEN
    RAISE EXCEPTION 'anonymous base-table access detected';
  END IF;
END;
$assertions$;

COMMIT;
