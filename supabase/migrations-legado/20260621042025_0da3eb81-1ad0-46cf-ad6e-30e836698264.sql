
-- Owner reply on reviews
ALTER TABLE public.shop_reviews
  ADD COLUMN IF NOT EXISTS owner_reply text,
  ADD COLUMN IF NOT EXISTS owner_replied_at timestamptz;

DROP POLICY IF EXISTS "Shop members can reply to reviews" ON public.shop_reviews;
CREATE POLICY "Shop members can reply to reviews"
  ON public.shop_reviews FOR UPDATE
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- Storage path on photos (for signed-URL flow against private bucket)
ALTER TABLE public.shop_photos
  ADD COLUMN IF NOT EXISTS storage_path text;

-- Storage policies on shop-assets for gallery/{shop_id}/...
DROP POLICY IF EXISTS "Gallery public read" ON storage.objects;
CREATE POLICY "Gallery public read"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
  );

DROP POLICY IF EXISTS "Gallery members upload" ON storage.objects;
CREATE POLICY "Gallery members upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
    AND public.is_shop_member(((storage.foldername(name))[2])::uuid, auth.uid())
  );

DROP POLICY IF EXISTS "Gallery members delete" ON storage.objects;
CREATE POLICY "Gallery members delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
    AND public.is_shop_member(((storage.foldername(name))[2])::uuid, auth.uid())
  );
