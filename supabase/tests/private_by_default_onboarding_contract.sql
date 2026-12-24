DO $contract$
DECLARE
  function_definition text;
BEGIN
  IF (
    SELECT pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid)
    FROM pg_catalog.pg_attrdef default_value
    JOIN pg_catalog.pg_attribute attribute
      ON attribute.attrelid = default_value.adrelid
     AND attribute.attnum = default_value.adnum
    WHERE default_value.adrelid = 'public.shops'::regclass
      AND attribute.attname = 'marketplace_visible'
  ) IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'marketplace_visible must default to false';
  END IF;

  IF (
    SELECT pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid)
    FROM pg_catalog.pg_attrdef default_value
    JOIN pg_catalog.pg_attribute attribute
      ON attribute.attrelid = default_value.adrelid
     AND attribute.attnum = default_value.adnum
    WHERE default_value.adrelid = 'public.shops'::regclass
      AND attribute.attname = 'bookings_enabled'
  ) IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'bookings_enabled must default to false';
  END IF;

  IF has_function_privilege(
       'anon', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
     -- desde a 20261124003140 o navegador não executa a casca (sem chamador: a loja nasce por
     -- brizu_criar_empresa, que chama private.create_shop_with_owner); só o servidor
     OR has_function_privilege(
       'authenticated', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'create_shop_with_owner ACL mismatch';
  END IF;

  -- No Brizu a função pública é a casca: exige identidade confirmada e delega a
  -- private.create_shop_with_owner, onde mora o endurecimento. As duas partes
  -- são conferidas.
  SELECT pg_catalog.pg_get_functiondef(routine.oid)
    INTO function_definition
    FROM pg_catalog.pg_proc routine
    JOIN pg_catalog.pg_namespace namespace
      ON namespace.oid = routine.pronamespace
   WHERE namespace.nspname = 'public'
     AND routine.proname = 'create_shop_with_owner'
     AND pg_catalog.pg_get_function_identity_arguments(routine.oid) =
       '_name text, _slug text, _phone text';

  IF function_definition IS NULL
     OR position('SECURITY DEFINER' IN function_definition) = 0
     OR position('auth.uid()' IN function_definition) = 0
     OR position('email_confirmed_at IS NOT NULL' IN function_definition) = 0
     OR position('phone_confirmed_at IS NOT NULL' IN function_definition) = 0
     OR position('verified identity required' IN function_definition) = 0
     OR position('RETURN private.create_shop_with_owner(_name, _slug, _phone)' IN function_definition) = 0
  THEN
    RAISE EXCEPTION 'create_shop_with_owner public wrapper mismatch';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(routine.oid)
    INTO function_definition
    FROM pg_catalog.pg_proc routine
    JOIN pg_catalog.pg_namespace namespace
      ON namespace.oid = routine.pronamespace
   WHERE namespace.nspname = 'private'
     AND routine.proname = 'create_shop_with_owner'
     AND pg_catalog.pg_get_function_identity_arguments(routine.oid) =
       '_name text, _slug text, _phone text';

  IF function_definition IS NULL
     OR position('marketplace_visible' IN function_definition) = 0
     OR position('bookings_enabled' IN function_definition) = 0
     OR position('barber-create:' IN function_definition) = 0
  THEN
    RAISE EXCEPTION 'create_shop_with_owner hardening mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.marketplace_shops
    WHERE branding IS NOT NULL
       OR whatsapp_status IS NOT NULL
       OR created_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'technical marketplace metadata leaked';
  END IF;
END;
$contract$;
