-- Desfaz 20261124003370 (ninguém entra na equipe sem aceitar; fotos só da gestão).
-- ATENÇÃO: reabre as falhas. A dona volta a pôr na equipe, pela API, a conta de qualquer pessoa, e qualquer pessoa da
-- equipe volta a trocar e apagar logotipo, capa e fotos. O app novo precisa destas rotinas: volte o app antes.
-- Perde-se: os convites ainda não aceitos (a dona convida de novo). Os papéis globais retirados não voltam: não
-- abriam estabelecimento nenhum e voltam sozinhos quando a pessoa entra numa equipe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "Brizu shop-assets gestao insere" ON storage.objects;
DROP POLICY "Brizu shop-assets gestao altera" ON storage.objects;
DROP POLICY "Brizu shop-assets gestao apaga" ON storage.objects;
CREATE POLICY "DZ23 shop-assets member delete" ON storage.objects FOR DELETE TO authenticated USING (((bucket_id = 'shop-assets'::text) AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())));
CREATE POLICY "DZ23 shop-assets member insert" ON storage.objects FOR INSERT TO authenticated WITH CHECK (((bucket_id = 'shop-assets'::text) AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())));
CREATE POLICY "DZ23 shop-assets member update" ON storage.objects FOR UPDATE TO authenticated USING (((bucket_id = 'shop-assets'::text) AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()))) WITH CHECK (((bucket_id = 'shop-assets'::text) AND public.is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid())));

DROP POLICY "Gestao grava fotos" ON public.shop_photos;
CREATE POLICY "Members manage shop photos" ON public.shop_photos TO authenticated USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP FUNCTION public.brizu_cancelar_convite_de_equipe(uuid, uuid, uuid);
DROP FUNCTION public.brizu_aceitar_convite_de_equipe(text, uuid);
DROP FUNCTION public.brizu_emitir_convite_de_equipe(uuid, text, public.member_role, uuid, text, timestamptz, uuid);
DROP FUNCTION private.brizu_pode_convidar(uuid, uuid, boolean);
DROP TABLE public.convites_de_equipe;

DROP TRIGGER shops_90_deixou_de_ser_dona ON public.shops;
DROP FUNCTION private.brizu_deixou_de_ser_dona();
DROP TRIGGER shop_members_90_saida_da_equipe ON public.shop_members;
DROP FUNCTION private.brizu_saida_da_equipe();
DROP FUNCTION private.brizu_retirar_papel_de_equipe(uuid);

DROP POLICY "Members: primary owner removes" ON public.shop_members;
CREATE POLICY "Members: primary owner write" ON public.shop_members TO authenticated USING (public.is_shop_primary_owner(shop_id, ( SELECT auth.uid() AS uid))) WITH CHECK (public.is_shop_primary_owner(shop_id, ( SELECT auth.uid() AS uid)));
GRANT INSERT, UPDATE ON TABLE public.shop_members TO authenticated;
COMMIT;

NOTIFY pgrst, 'reload schema';
