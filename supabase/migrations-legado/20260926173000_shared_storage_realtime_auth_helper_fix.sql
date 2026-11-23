BEGIN;

DROP POLICY IF EXISTS "DZ23 shop-assets member read" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member insert" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member update" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 shop-assets member delete" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member read" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member insert" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member update" ON storage.objects;
DROP POLICY IF EXISTS "DZ23 before-after member delete" ON storage.objects;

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

COMMIT;
