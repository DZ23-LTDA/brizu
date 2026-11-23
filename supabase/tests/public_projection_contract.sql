DO $contract$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'marketplace_shops',
    'marketplace_shop_stats',
    'public_services',
    'public_professionals'
  ]
  LOOP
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

    IF to_regclass(format('dz23_public_projection.%I', view_name)) IS NULL
       OR NOT has_table_privilege(
         'anon',
         format('dz23_public_projection.%I', view_name),
         'SELECT'
       )
    THEN
      RAISE EXCEPTION 'private public-projection boundary mismatch: %', view_name;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.shops', 'SELECT')
     OR has_table_privilege('anon', 'public.services', 'SELECT')
     OR has_table_privilege('anon', 'public.professionals', 'SELECT')
  THEN
    RAISE EXCEPTION 'anonymous base-table access detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.marketplace_shops WHERE whatsapp_status IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'technical WhatsApp state leaked by marketplace_shops';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.public_professionals professional
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.professional_services assignment
      JOIN public.services service
        ON service.id = assignment.service_id
       AND service.shop_id = assignment.shop_id
      WHERE assignment.shop_id = professional.shop_id
        AND assignment.professional_id = professional.id
        AND service.active = true
        AND service.public_visible = true
    )
  ) THEN
    RAISE EXCEPTION 'unassigned professional leaked by public projection';
  END IF;
END;
$contract$;
