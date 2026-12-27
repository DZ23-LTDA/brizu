BEGIN;

DO $contract$
DECLARE
  _missing text[];
  _regra_da_gestao constant text := '((bucket_id = ''shop-assets''::text) AND '
    || 'is_shop_manager(private.storage_shop_id(bucket_id, name), uid()))';
BEGIN
  IF private.storage_shop_id('shop-assets', '11111111-1111-4111-8111-111111111111/logo.png')
       IS DISTINCT FROM '11111111-1111-4111-8111-111111111111'::uuid THEN
    RAISE EXCEPTION 'shop-assets direct path parser contract failed';
  END IF;

  IF private.storage_shop_id('shop-assets', 'gallery/11111111-1111-4111-8111-111111111111/photo.png')
       IS DISTINCT FROM '11111111-1111-4111-8111-111111111111'::uuid THEN
    RAISE EXCEPTION 'shop-assets gallery path parser contract failed';
  END IF;

  IF private.storage_shop_id('before-after', '11111111-1111-4111-8111-111111111111/client/before.png')
       IS DISTINCT FROM '11111111-1111-4111-8111-111111111111'::uuid THEN
    RAISE EXCEPTION 'before-after path parser contract failed';
  END IF;

  IF private.storage_shop_id('shop-assets', 'not-a-uuid/file.png') IS NOT NULL THEN
    RAISE EXCEPTION 'invalid storage path must fail closed';
  END IF;

  SELECT array_agg(required.id ORDER BY required.id)
    INTO _missing
    -- limites do Brizu (migração 20261124000210_brizu_limites_de_fotos)
    FROM (VALUES
      ('before-after', false, 3145728::bigint),
      ('catalog-media', false, 3145728::bigint),
      ('shop-assets', false, 2097152::bigint)
    ) AS required(id, public, file_size_limit)
   WHERE NOT EXISTS (
     SELECT 1
       FROM storage.buckets AS b
      WHERE b.id = required.id
        AND b.public = required.public
        AND b.file_size_limit = required.file_size_limit
   );

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'missing or invalid storage bucket contracts: %', _missing;
  END IF;

  SELECT array_agg(required.policyname ORDER BY required.policyname)
    INTO _missing
    FROM (VALUES
      ('DZ23 shop-assets public read'),
      ('DZ23 shop-assets member read'),
      ('Brizu shop-assets gestao insere'),
      ('Brizu shop-assets gestao altera'),
      ('Brizu shop-assets gestao apaga'),
      ('DZ23 before-after member read'),
      ('DZ23 before-after member insert'),
      ('DZ23 before-after member update'),
      ('DZ23 before-after member delete')
    ) AS required(policyname)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_policies AS p
      WHERE p.schemaname = 'storage'
        AND p.tablename = 'objects'
        AND p.policyname = required.policyname
   );

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'missing storage policies: %', _missing;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'storage'
       AND tablename = 'objects'
       AND policyname IN (
         'Public Read shop-assets',
         'Public Read shop-assets restricted',
         'Shop Members Upload shop-assets',
         'shop-assets read',
         'shop-assets insert',
         'shop-assets update',
         'shop-assets delete',
         'DZ23 shop-assets member insert',
         'DZ23 shop-assets member update',
         'DZ23 shop-assets member delete',
         'Gallery public read',
         'Gallery members upload',
         'Gallery members delete',
         'before-after members read',
         'before-after members write'
       )
  ) THEN
    RAISE EXCEPTION 'legacy storage policies remain active';
  END IF;

  -- logotipo, capa e fotos são gravados só pela gestão (20261124003370). A regra é comparada inteira: "true OR gestão" ou
  -- outra política permissiva ao lado também abririam a pasta. São as únicas de escrita do Storage: política nova entra aqui.
  SELECT array_agg(p.policyname::text ORDER BY p.policyname)
    INTO _missing
    FROM pg_catalog.pg_policies AS p
   WHERE p.schemaname = 'storage'
     AND p.tablename = 'objects'
     AND p.permissive = 'PERMISSIVE'
     AND p.cmd <> 'SELECT'
     AND (coalesce(p.qual, 'false') <> 'false' OR coalesce(p.with_check, 'false') <> 'false') -- "false" não abre nada
     AND NOT (p.policyname IN ('Brizu shop-assets gestao insere', 'Brizu shop-assets gestao altera', 'Brizu shop-assets gestao apaga')
              AND p.roles::text[] = ARRAY['authenticated']
              AND (p.cmd = 'INSERT' OR pg_catalog.replace(p.qual, 'auth.uid()', 'uid()') = _regra_da_gestao)
              AND (p.cmd = 'DELETE' OR pg_catalog.replace(p.with_check, 'auth.uid()', 'uid()') = _regra_da_gestao));

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'shop-assets write policies are not limited to management: %', _missing;
  END IF;

  SELECT array_agg(required.table_name ORDER BY required.table_name)
    INTO _missing
    FROM (VALUES
      ('appointments'),
      ('barber_schedule_blocks'),
      ('whatsapp_conversations'),
      ('whatsapp_messages')
    ) AS required(table_name)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_publication_tables AS pt
      WHERE pt.pubname = 'supabase_realtime'
        AND pt.schemaname = 'public'
        AND pt.tablename = required.table_name
   )
      OR NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = required.table_name
        AND c.relreplident = 'd'
        AND c.relrowsecurity = true
   )
      -- appointments é lida por coluna desde a 20261124003460; o Realtime confere coluna a coluna (chave e filtros)
      OR (required.table_name <> 'appointments'
          AND NOT pg_catalog.has_table_privilege('authenticated', pg_catalog.format('public.%I', required.table_name), 'SELECT'))
      OR pg_catalog.has_any_column_privilege('anon', pg_catalog.format('public.%I', required.table_name), 'SELECT');

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'invalid realtime table contracts: %', _missing;
  END IF;

  -- sem uma destas colunas a agenda deixa de se atualizar sozinha; a anotação interna não sai nem pelo aviso
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['id', 'shop_id', 'professional_id']) AS coluna
              WHERE NOT pg_catalog.has_column_privilege('authenticated', 'public.appointments', coluna, 'SELECT'))
     OR pg_catalog.has_column_privilege('authenticated', 'public.appointments', 'notes', 'SELECT') THEN
    RAISE EXCEPTION 'invalid realtime column contract: appointments';
  END IF;

  -- registros internos (20261124003159): fechados ao navegador e FORA do realtime (nada os assina; whatsapp_message_logs
  -- saiu da publicação)
  SELECT array_agg(c.relname ORDER BY c.relname)
    INTO _missing
    FROM pg_catalog.pg_class AS c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('ai_usage_logs', 'integration_logs', 'audit_logs', 'error_logs', 'whatsapp_message_logs', 'whatsapp_audit_logs')
     AND (EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables AS pt
                   WHERE pt.schemaname = 'public' AND pt.tablename = c.relname)
          OR pg_catalog.has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR pg_catalog.has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
          OR pg_catalog.has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR NOT c.relrowsecurity);

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'internal log tables are not closed to the browser: %', _missing;
  END IF;

  -- a conferência acima só olha o que existe: uma tabela que sumiu não pode passar em branco
  IF (SELECT count(*) FROM pg_catalog.pg_class AS c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
         AND c.relname IN ('ai_usage_logs', 'integration_logs', 'audit_logs', 'error_logs', 'whatsapp_message_logs', 'whatsapp_audit_logs')) <> 6 THEN
    RAISE EXCEPTION 'internal log tables are missing (expected 6)';
  END IF;

  IF NOT pg_catalog.has_table_privilege('authenticated', 'public.barber_schedule_blocks', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.barber_schedule_blocks', 'UPDATE')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.barber_schedule_blocks', 'DELETE') THEN
    RAISE EXCEPTION 'barber_schedule_blocks authenticated write grants are incomplete';
  END IF;
END;
$contract$;

ROLLBACK;
