-- Desfaz 20261124003372 (caixa e item de comanda conferidos). Primeiro o app volta, depois este arquivo.
-- Volta a brecha: a equipe grava no caixa direto pela API, com autor e data livres, a dona e a sócia mudam o esperado de
-- um caixa fechado, e o item aceita qualquer total e qualquer nome.
-- O registro de quem mudou preço (preco_cadastro_cents, incluido_por) é APAGADO: exporte antes, se precisar dele.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_precos_diferentes(uuid, timestamp with time zone, uuid, text);
DROP TRIGGER IF EXISTS brizu_caixa_do_lancamento_so_servidor ON public.finance_entries;
DROP FUNCTION IF EXISTS private.brizu_caixa_do_lancamento_so_servidor();
DROP TRIGGER IF EXISTS brizu_item_da_comanda_registra ON public.comanda_items;
DROP FUNCTION IF EXISTS private.brizu_item_da_comanda_registra();
DROP INDEX IF EXISTS public.comanda_items_fora_do_cadastro_idx;
ALTER TABLE public.comanda_items
  DROP CONSTRAINT IF EXISTS comanda_items_total_confere,
  DROP CONSTRAINT IF EXISTS comanda_items_preco_nao_negativo,
  DROP COLUMN IF EXISTS incluido_por,
  DROP COLUMN IF EXISTS preco_cadastro_cents;

DROP FUNCTION IF EXISTS public.brizu_movimentar_caixa(uuid, text, integer, text);
DROP FUNCTION IF EXISTS public.brizu_abrir_caixa(uuid, integer, text);
DROP POLICY IF EXISTS "cash_movements: staff select" ON public.cash_movements;
DROP POLICY IF EXISTS "cash_movements: staff manage" ON public.cash_movements;
CREATE POLICY "cash_movements: staff manage" ON public.cash_movements TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid())) WITH CHECK (public.is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "cash_sessions: staff insert" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff insert" ON public.cash_register_sessions FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()));
GRANT INSERT ON public.cash_register_sessions, public.cash_movements TO authenticated;

COMMIT;
