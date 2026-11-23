
CREATE POLICY "shop members upload whatsapp-media"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );

CREATE POLICY "shop members read whatsapp-media"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );

CREATE POLICY "service_role full access whatsapp-media"
  ON storage.objects FOR ALL TO service_role
  USING (bucket_id = 'whatsapp-media')
  WITH CHECK (bucket_id = 'whatsapp-media');
