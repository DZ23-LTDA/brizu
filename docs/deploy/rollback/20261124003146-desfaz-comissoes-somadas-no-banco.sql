-- Rollback da 20261124003146 (comissões somadas e pagas no banco). Volte o app ANTES:
-- /admin/comissoes e /professional/comissoes chamam estas rotinas e, sem elas, mostram
-- "Não foi possível carregar". O sócio (membro owner) volta a ver Comissões e Financeiro vazios, e apagar
-- pela API um profissional com comissão volta a apagar a comissão junto. Nenhum dado muda: as comissões já pagas continuam pagas.
-- Depois, REGERE a ACL do corte a partir do banco (gerar-reconciliar-acl-funcoes.sql) ou
-- volte o commit: o reconciliar-acl-funcoes.sql deste commit cita as rotinas e falha sem elas.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_comissoes_pagar_todas(uuid, uuid, timestamp with time zone, bigint, bigint);
DROP FUNCTION IF EXISTS public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_comissoes_minhas(uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_comissoes_resumo(uuid);

DROP TRIGGER IF EXISTS professionals_05_historico_nao_se_apaga ON public.professionals;
DROP FUNCTION IF EXISTS private.brizu_profissional_com_historico_nao_se_apaga();

CREATE OR REPLACE FUNCTION public.dz23_pay_commissions(_commission_ids uuid[])
 RETURNS TABLE(id uuid, status text, paid_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  requested_count integer;
  matched_count integer;
  shop_count integer;
  target_shop uuid;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;

  SELECT count(*)
    INTO requested_count
    FROM (SELECT DISTINCT value FROM unnest(_commission_ids) AS input(value)) requested;

  IF requested_count = 0 OR requested_count > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid commission selection';
  END IF;

  -- 1ª conferência SEM trava: quem não pode pagar não chega a travar linha
  -- nenhuma (senão um profissional que conhece ids poderia segurar o pagamento
  -- da loja repetindo chamadas recusadas).
  SELECT count(*), count(DISTINCT commission.shop_id), min(commission.shop_id::text)::uuid
    INTO matched_count, shop_count, target_shop
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids);

  -- todos os ids existem e são de UMA loja só; senão recusa tudo
  IF matched_count <> requested_count OR shop_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  -- só a dona principal dessa loja (sem papel de plataforma)
  IF NOT public.is_shop_primary_owner(target_shop, caller_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  -- Stable order prevents deadlocks when two batch requests overlap.
  -- Só as linhas da loja já autorizada.
  PERFORM commission.id
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop
   ORDER BY commission.id
   FOR UPDATE;

  -- 2ª conferência COM trava: nada mudou de loja entre a 1ª e a trava
  SELECT count(*)
    INTO matched_count
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop;

  IF matched_count <> requested_count THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  IF NOT public.dz23_can_write(target_shop) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop is read-only';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.commissions commission
     WHERE commission.id = ANY (_commission_ids)
       AND commission.status = 'canceled'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'canceled commission cannot be paid';
  END IF;

  RETURN QUERY
  UPDATE public.commissions commission
     SET status = 'paid',
         paid_at = COALESCE(commission.paid_at, statement_timestamp()),
         updated_at = statement_timestamp()
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop
  RETURNING commission.id, commission.status, commission.paid_at;
END;
$function$;

ALTER POLICY "finance entries: primary owner read" ON public.finance_entries
  USING (public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
ALTER POLICY "finance entries: primary owner insert" ON public.finance_entries
  WITH CHECK (
    created_by = auth.uid()
    AND (public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
    AND (category_id IS NULL OR EXISTS (
      SELECT 1 FROM public.finance_categories category
       WHERE category.id = finance_entries.category_id AND category.shop_id = finance_entries.shop_id
    ))
  );
ALTER POLICY "finance categories: primary owner read" ON public.finance_categories
  USING (public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
ALTER POLICY "finance categories: primary owner insert" ON public.finance_categories
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
ALTER POLICY "commissions: owner or assigned professional read" ON public.commissions
  USING (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
    OR EXISTS (
      SELECT 1 FROM public.my_professional_records() mine
       WHERE mine.id = commissions.professional_id AND mine.shop_id = commissions.shop_id
    )
  );

COMMIT;
