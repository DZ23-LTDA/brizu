-- Desfaz 20261124003562: a dona e a sócia voltam a poder gravar direto no livro, como a tela antiga faz. Rode ANTES do desfazer da
-- 20261124003556, com o app parado, na mesma janela em que ele volta.
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT INSERT ON public.finance_entries TO authenticated;
CREATE POLICY "finance entries: primary owner insert" ON public.finance_entries FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND (public.brizu_dona_da_loja(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
    AND (category_id IS NULL OR EXISTS (
      SELECT 1 FROM public.finance_categories category
       WHERE category.id = finance_entries.category_id AND category.shop_id = finance_entries.shop_id
    ))
  );

COMMIT;
