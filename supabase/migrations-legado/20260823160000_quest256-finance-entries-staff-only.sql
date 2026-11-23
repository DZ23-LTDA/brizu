-- quest256 — finance_entries: restringir ao staff (não a qualquer membro)
--
-- Achado na varredura funcional autenticada (RBAC): a policy `fin_entries_members`
-- usava is_shop_member(), então um `professional` conseguia LER e ESCREVER o
-- livro financeiro da loja (receitas/despesas). O modelo documentado — e já
-- aplicado em clients/cash_register_sessions — restringe financeiro ao
-- is_shop_staff (owner/admin/manager/reception; professional EXCLUÍDO).
--
-- Idempotente. Só reduz acesso (hardening), nunca amplia.

DROP POLICY IF EXISTS "fin_entries_members" ON public.finance_entries;
DROP POLICY IF EXISTS "fin_entries_staff" ON public.finance_entries;

CREATE POLICY "fin_entries_staff" ON public.finance_entries
  FOR ALL
  USING (public.is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()));
