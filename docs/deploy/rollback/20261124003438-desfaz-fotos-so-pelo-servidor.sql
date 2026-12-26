-- Desfaz 20261124003438: a gestão volta a gravar logotipo, capa e galeria direto no Storage (as políticas da 20261124003370).
-- ATENÇÃO: reabre a falha. Quem fala direto com o Storage volta a guardar foto com a localização dentro.
-- O app novo funciona com ou sem estas políticas; o app antigo só envia fotos com elas.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE POLICY "Brizu shop-assets gestao insere" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));
CREATE POLICY "Brizu shop-assets gestao altera" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()))
  WITH CHECK (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));
CREATE POLICY "Brizu shop-assets gestao apaga" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));

COMMIT;
