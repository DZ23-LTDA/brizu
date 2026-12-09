-- PLANO-BRIZU R24 (parte A): leitura de comandas e comanda_items por papel.
--
-- Antes: a política "Shop members manage comandas" (e a irmã de comanda_items)
-- deixava QUALQUER membro da loja (is_shop_member) ler todas as comandas, com
-- total_cents, discount_cents e payment_method: a recepção, e até o
-- profissional, que nem tem tela de comandas, somavam o faturamento da loja
-- inteira pela API, passando por cima da regra "financeiro só da dona".
--
-- Agora (authenticated só tem SELECT em comandas; em comanda_items, SELECT e
-- INSERT; abrir, fechar, cancelar e remover item são RPCs SECURITY DEFINER):
--  - gestão (dona pelo shops.owner_id, e membros owner, admin e manager:
--    public.is_shop_manager) lê todas as comandas da loja, como antes;
--  - recepção (public.is_shop_staff, que inclui reception) lê só as comandas
--    ABERTAS e as fechadas ou canceladas desde o início do DIA no fuso da loja
--    (shops.timezone, com America/Sao_Paulo quando a loja não é achada, o mesmo
--    padrão de src/lib/shop-clock.ts). É o "conferir o dia" da recepção; não
--    depende de caixa aberto. Comanda fechada sem closed_at não entra, nem a
--    com closed_at depois do instante da consulta (mesmo teto das RPCs do
--    financeiro);
--  - profissional, cliente e quem é de outra loja não leem comanda nenhuma
--    direto (comissões e histórico vêm de RPCs SECURITY DEFINER);
--  - comanda_items: a leitura segue a comanda mãe (subconsulta em comandas, que
--    aplica a RLS acima); o INSERT de item fica com a equipe de atendimento
--    (is_shop_staff) em vez de qualquer membro, e só numa comanda aberta da
--    mesma loja. A trava de comanda aberta (private.guard_open_comanda_item_mutation)
--    e a dz23_write_gate continuam.
-- Papéis (definições no banco): is_shop_manager = shops.owner_id ou membro
-- owner/admin/manager; is_shop_staff = isso + reception (NÃO inclui
-- professional); is_shop_member = qualquer linha em shop_members ou owner_id.
-- Escrita em comandas: authenticated não tem INSERT/UPDATE/DELETE em comandas
-- nem DELETE em comanda_items (privilégio de tabela, antes e depois desta
-- migração); abrir, cancelar e remover item são as RPCs dz23_open_comanda,
-- dz23_cancel_comanda e dz23_remove_comanda_item (a tela ainda grava direto:
-- risco R28, corrigido no lote seguinte).
-- Nenhuma view e nenhuma função SECURITY INVOKER lê comandas (conferido no
-- banco: as 11 funções que leem são SECURITY DEFINER), então só a leitura
-- direta pela API muda.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_inicio_do_dia_da_loja(_shop_id uuid)
RETURNS timestamp with time zone
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  -- 00:00 de hoje no relógio da loja, como instante
  SELECT date_trunc('day', statement_timestamp() AT TIME ZONE f.fuso) AT TIME ZONE f.fuso
    FROM (
      SELECT coalesce(
               (SELECT s.timezone FROM public.shops s WHERE s.id = _shop_id),
               'America/Sao_Paulo'
             ) AS fuso
    ) f
$$;

COMMENT ON FUNCTION public.brizu_inicio_do_dia_da_loja(uuid) IS
  'Brizu: início do dia de hoje (00:00) no fuso da loja (shops.timezone; America/Sao_Paulo se a loja não existir). Usada pela RLS de comandas da recepção. PLANO-BRIZU R24.';

REVOKE ALL ON FUNCTION public.brizu_inicio_do_dia_da_loja(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_inicio_do_dia_da_loja(uuid) TO authenticated, service_role;

-- Remove TODAS as políticas de comandas e comanda_items, menos a restritiva
-- dz23_write_gate: uma política permissiva a mais no banco de destino (criada à
-- mão ou por versão divergente) somaria leitura por OR e anularia a regra por
-- papel. Depois ficam só as políticas desta migração (o teste
-- tests/sql/comandas-leitura-por-papel.sql confere o conjunto exato).
-- As duas das migrações anteriores vão também em DROP literal (mesmo efeito do
-- laço), para o leitor de paridade de scripts/test-db-local.mjs enxergar.
DROP POLICY IF EXISTS "Shop members manage comandas" ON public.comandas;
DROP POLICY IF EXISTS "Shop members manage comanda items" ON public.comanda_items;
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT tablename, policyname
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('comandas', 'comanda_items')
       AND policyname <> 'dz23_write_gate'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;

CREATE POLICY comandas_leitura_gestao ON public.comandas
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

CREATE POLICY comandas_leitura_recepcao_do_dia ON public.comandas
  FOR SELECT TO authenticated
  USING (
    public.is_shop_staff(shop_id, auth.uid())
    AND (
      status = 'open'
      OR (closed_at >= public.brizu_inicio_do_dia_da_loja(shop_id)
          AND closed_at <= statement_timestamp())
    )
  );

CREATE POLICY comanda_items_leitura_pela_comanda ON public.comanda_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.comandas c
       WHERE c.id = comanda_items.comanda_id
         AND c.shop_id = comanda_items.shop_id
    )
  );

-- incluir item: equipe de atendimento, e só numa comanda ABERTA da MESMA loja
-- (defesa em profundidade além do gatilho de comanda aberta: um comanda_id de
-- outra loja nunca recebe item, nem com o shop_id da loja de quem inclui)
CREATE POLICY comanda_items_inclusao_pela_equipe ON public.comanda_items
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_shop_staff(shop_id, auth.uid())
    AND EXISTS (
      SELECT 1
        FROM public.comandas c
       WHERE c.id = comanda_items.comanda_id
         AND c.shop_id = comanda_items.shop_id
         AND c.status = 'open'
    )
  );

COMMIT;
