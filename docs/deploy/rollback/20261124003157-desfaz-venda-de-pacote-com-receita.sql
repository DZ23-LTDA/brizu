-- Desfaz 20261124003157 (a venda do pacote e a receita numa transação só).
-- O app desta versão chama public.brizu_vender_pacote: volte o app ANTES deste SQL (o app anterior grava
-- client_packages e a receita pela sessão, com o defeito de a receita da gerência não entrar).
-- A função sai. As colunas client_packages.pedido_id e finance_entries.client_package_id (e os índices
-- delas) só saem se estiverem vazias: com dado, guardam o pedido e a ligação receita -> pacote das
-- vendas já feitas e FICAM (nulas para o app anterior, que não as cita). A migração, reaplicada, as
-- reaproveita (ADD COLUMN IF NOT EXISTS).
-- No mesmo procedimento: tirar o arquivo da migração e a versão 3157 da lista do pré-voo, e reverter o
-- roteiro de ACL do corte.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer);

-- o app anterior vende por INSERT direto da gestão (como na 20261124003125)
GRANT INSERT ON public.client_packages TO authenticated, service_role;
DROP POLICY IF EXISTS "ClientPkg: gestao vende" ON public.client_packages;
CREATE POLICY "ClientPkg: gestao vende" ON public.client_packages
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()));

-- a coluna pode já ter saído (roteiro rodado de novo): só então nada a fazer
DO $desfaz$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.finance_entries'::regclass
                AND attname = 'client_package_id' AND NOT attisdropped) THEN
    IF EXISTS (SELECT 1 FROM public.finance_entries WHERE client_package_id IS NOT NULL) THEN
      RAISE NOTICE '003157: finance_entries.client_package_id tem dado e fica (ligação receita -> pacote)';
    ELSE
      DROP INDEX IF EXISTS public.finance_entries_uma_receita_por_pacote;
      ALTER TABLE public.finance_entries DROP COLUMN client_package_id;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.client_packages'::regclass
                AND attname = 'pedido_id' AND NOT attisdropped) THEN
    IF EXISTS (SELECT 1 FROM public.client_packages WHERE pedido_id IS NOT NULL) THEN
      RAISE NOTICE '003157: client_packages.pedido_id tem dado e fica (pedido das vendas feitas)';
    ELSE
      DROP INDEX IF EXISTS public.client_packages_um_por_pedido;
      ALTER TABLE public.client_packages DROP COLUMN pedido_id;
    END IF;
  END IF;
END
$desfaz$;

-- tira a versão do histórico: sem isso o próximo deploy a daria como aplicada e não a reaplicaria
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003157';
  END IF;
END
$historico$;

COMMIT;
