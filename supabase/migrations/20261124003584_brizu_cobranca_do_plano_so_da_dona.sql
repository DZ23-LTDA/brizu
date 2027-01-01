-- Item 1.312: a cobrança do plano do Brizu é assunto da dona, e os códigos dela não saem pela API.
--
-- Antes: pix_charges abria a qualquer membro (is_shop_member): recepção e profissional liam plano, valor e o código do Pix.
-- E stripe_subscriptions entregava o cadastro e a assinatura na Stripe a quem contratou e ao suporte na conta dela.
--
-- Agora: a cobrança só abre para a dona e a sócia (brizu_dona_da_loja, a régua de /admin/assinaturas), e o suporte segue vendo
-- plano, valor e situação. Os códigos (Pix, provedor, Stripe) ficam só no servidor: nenhuma tela os lê, e o Pix avulso do plano
-- não é mais gerado (o plano é pago no checkout, que só a dona principal abre). A escrita já era só do servidor.
--
-- COLUNA NOVA nas duas tabelas nasce SEM leitura pela API: a migração dela dá GRANT SELECT (coluna) se alguma tela a ler
-- (tests/sql/cobranca-do-plano-so-da-dona.sql cobra a decisão).
-- Desfazer: docs/deploy/rollback/20261124003584-desfaz-cobranca-do-plano-so-da-dona.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS pix_charges_member_read ON public.pix_charges;
DROP POLICY IF EXISTS "pix_charges: dona e socia leem" ON public.pix_charges;
CREATE POLICY "pix_charges: dona e socia leem" ON public.pix_charges
  FOR SELECT TO authenticated USING (public.brizu_dona_da_loja(shop_id, auth.uid()));

REVOKE SELECT ON public.pix_charges, public.stripe_subscriptions FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  t record;
  v_colunas text;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('public.pix_charges'::regclass, ARRAY['correlation_id', 'gateway_charge_id', 'br_code', 'qr_code_image']),
      ('public.stripe_subscriptions'::regclass, ARRAY['stripe_customer_id', 'stripe_subscription_id'])) AS x(tabela, fechadas)
  LOOP
    SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
      INTO v_colunas
      FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = t.tabela AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> ALL (t.fechadas);
    EXECUTE format('GRANT SELECT (%s) ON %s TO authenticated', v_colunas, t.tabela);
  END LOOP;
END $$;

COMMIT;
