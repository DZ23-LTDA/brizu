CREATE POLICY "client_photos_member_select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));
CREATE POLICY "client_photos_member_write" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));
CREATE POLICY "client_photos_member_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));