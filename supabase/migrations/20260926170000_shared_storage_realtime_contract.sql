BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE CREATE ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.storage_shop_id(_bucket_id text, _name text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
DECLARE
  _parts text[];
  _candidate text;
BEGIN
  _parts := pg_catalog.string_to_array(_name, '/');

  IF _bucket_id = 'shop-assets' AND _parts[1] = 'gallery' THEN
    _candidate := _parts[2];
  ELSIF _bucket_id IN ('shop-assets', 'before-after') THEN
    _candidate := _parts[1];
  ELSE
    RETURN NULL;
  END IF;

  IF _candidate IS NULL OR _candidate !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;

  RETURN _candidate::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.storage_shop_id(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.storage_shop_id(text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.storage_asset_is_public(_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.shops AS s
     WHERE s.id = private.storage_shop_id('shop-assets', _name)
       AND s.marketplace_visible = true
       AND s.plan_status = 'active'
       AND s.claim_status = 'claimed'
       AND (
         s.logo_url = _name
         OR s.cover_url = _name
         OR EXISTS (
           SELECT 1
             FROM public.shop_photos AS p
            WHERE p.shop_id = s.id
              AND p.storage_path = _name
         )
       )
  );
$function$;

REVOKE ALL ON FUNCTION private.storage_asset_is_public(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.storage_asset_is_public(text) TO anon, authenticated, service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('shop-assets', 'shop-assets', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  ('before-after', 'before-after', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('catalog-media', 'catalog-media', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public Read shop-assets" ON storage.objects;
DROP POLICY IF EXISTS "Public Read shop-assets restricted" ON storage.objects;
DROP POLICY IF EXISTS "Shop Members Upload shop-assets" ON storage.objects;
DROP POLICY IF EXISTS "shop-assets read" ON storage.objects;
DROP POLICY IF EXISTS "shop-assets insert" ON storage.objects;
DROP POLICY IF EXISTS "shop-assets update" ON storage.objects;
DROP POLICY IF EXISTS "shop-assets delete" ON storage.objects;
DROP POLICY IF EXISTS "Gallery public read" ON storage.objects;
DROP POLICY IF EXISTS "Gallery members upload" ON storage.objects;
DROP POLICY IF EXISTS "Gallery members delete" ON storage.objects;
DROP POLICY IF EXISTS "before-after members read" ON storage.objects;
DROP POLICY IF EXISTS "before-after members write" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets public read" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member read" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member insert" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member update" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member delete" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member read" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member insert" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member update" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member delete" ON storage.objects;

CREATE POLICY "DZ23 shop-assets public read"
ON storage.objects
FOR SELECT
TO anon, authenticated
USING (
  bucket_id = 'shop-assets'
  AND private.storage_asset_is_public(name)
);

CREATE POLICY "DZ23 shop-assets member read"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 shop-assets member insert"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'shop-assets'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 shop-assets member update"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
)
WITH CHECK (
  bucket_id = 'shop-assets'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 shop-assets member delete"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 before-after member read"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'before-after'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 before-after member insert"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'before-after'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 before-after member update"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'before-after'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
)
WITH CHECK (
  bucket_id = 'before-after'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

CREATE POLICY "DZ23 before-after member delete"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'before-after'
  AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())
);

ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barber_schedule_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;

REVOKE SELECT ON TABLE public.appointments FROM anon;
REVOKE SELECT ON TABLE public.barber_schedule_blocks FROM anon;
REVOKE SELECT ON TABLE public.whatsapp_conversations FROM anon;
REVOKE SELECT ON TABLE public.whatsapp_messages FROM anon;
REVOKE SELECT ON TABLE public.whatsapp_message_logs FROM anon;

GRANT SELECT ON TABLE public.appointments TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.barber_schedule_blocks TO authenticated;
GRANT ALL ON TABLE public.barber_schedule_blocks TO service_role;
GRANT SELECT ON TABLE public.whatsapp_conversations TO authenticated, service_role;
GRANT SELECT ON TABLE public.whatsapp_messages TO authenticated, service_role;
GRANT SELECT ON TABLE public.whatsapp_message_logs TO authenticated, service_role;

ALTER TABLE public.appointments REPLICA IDENTITY DEFAULT;
ALTER TABLE public.barber_schedule_blocks REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_conversations REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_messages REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_message_logs REPLICA IDENTITY DEFAULT;

DO $block$
DECLARE
  _table_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'required publication supabase_realtime is missing';
  END IF;

  FOREACH _table_name IN ARRAY ARRAY[
    'appointments',
    'barber_schedule_blocks',
    'whatsapp_conversations',
    'whatsapp_messages',
    'whatsapp_message_logs'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = _table_name
    ) THEN
      EXECUTE pg_catalog.format(
        'ALTER PUBLICATION supabase_realtime ADD TABLE public.%I',
        _table_name
      );
    END IF;
  END LOOP;
END;
$block$;

COMMIT;
