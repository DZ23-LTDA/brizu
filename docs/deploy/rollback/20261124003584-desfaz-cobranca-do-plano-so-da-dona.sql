-- Rollback da 20261124003584 (item 1.312): a cobrança do plano volta a abrir para toda a equipe, e os códigos voltam a sair pela
-- API. REABRE a exposição. O app não precisa voltar. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS "pix_charges: dona e socia leem" ON public.pix_charges;
DROP POLICY IF EXISTS pix_charges_member_read ON public.pix_charges;
CREATE POLICY pix_charges_member_read ON public.pix_charges
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));

-- tira os privilégios por coluna junto e devolve o da tabela
REVOKE SELECT ON public.pix_charges, public.stripe_subscriptions FROM authenticated;
GRANT SELECT ON public.pix_charges, public.stripe_subscriptions TO authenticated;

COMMIT;
