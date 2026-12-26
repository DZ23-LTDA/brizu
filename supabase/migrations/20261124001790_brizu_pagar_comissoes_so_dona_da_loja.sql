-- dz23_pay_commissions só para a dona da loja, e só com comissões de UMA loja.
--
-- Por quê: a RPC aceitava "dona principal da loja da comissão OU qualquer
-- super_admin da plataforma". Como é SECURITY DEFINER e o authenticated a
-- executa, um super_admin pelo PostgREST marcava como paga a comissão de
-- qualquer loja, sem vínculo e sem rastro. E como a conferência era por linha,
-- uma dona de duas lojas podia, numa chamada só, misturar comissões das duas.
--
-- Quem paga: o mesmo grupo das outras saídas de dinheiro da loja — a política
-- de escrita de commissions ("Comm: primary owner write") e o request_refund
-- usam is_shop_primary_owner. Nenhum uso da plataforma chama esta RPC (só a tela
-- /admin/comissoes); suporte que precise mexer vai pelo servidor, com auditoria.
--
-- Muda SÓ o miolo. Mantém nome, assinatura (_commission_ids uuid[]), retorno,
-- LANGUAGE plpgsql, SECURITY DEFINER, search_path = pg_catalog, dono e grants
-- (CREATE OR REPLACE preserva o ACL; a checagem no fim confere). Continua:
-- trava as linhas em ordem estável, recusa id inexistente, loja só leitura e
-- comissão cancelada, e preserva o paid_at de quem já estava pago. A trava
-- agora vem DEPOIS da autorização (quem não pode pagar não trava nada) e a
-- loja é reconferida já com as linhas travadas.
--
-- Prova por papel: supabase/verificacoes/pagar-comissoes-so-dona.sql.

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

-- Confere o que a migração promete (falha o deploy se algo divergir).
DO $confere$
DECLARE
  f record;
  acl text[];
BEGIN
  SELECT p.prosecdef, p.provolatile, l.lanname, p.proconfig, p.prosrc
    INTO f
    FROM pg_proc p
    JOIN pg_language l ON l.oid = p.prolang
   WHERE p.oid = 'public.dz23_pay_commissions(uuid[])'::regprocedure;

  IF NOT f.prosecdef OR f.provolatile <> 'v' OR f.lanname <> 'plpgsql'
     OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] THEN
    RAISE EXCEPTION 'dz23_pay_commissions: atributos mudaram (secdef %, volatilidade %, linguagem %, config %)',
      f.prosecdef, f.provolatile, f.lanname, f.proconfig;
  END IF;

  IF position('super_admin' IN lower(f.prosrc)) > 0 OR position('has_role' IN lower(f.prosrc)) > 0 THEN
    RAISE EXCEPTION 'dz23_pay_commissions: ainda consulta papel de plataforma';
  END IF;

  -- position() e não LIKE: no LIKE o _ é curinga
  IF position('is_shop_primary_owner(target_shop, caller_id)' IN f.prosrc) = 0
     OR position('shop_count <> 1' IN f.prosrc) = 0 THEN
    RAISE EXCEPTION 'dz23_pay_commissions: conferência de dona ou de loja única sumiu';
  END IF;

  -- a trava vem depois da autorização (quem não pode pagar não trava linha)
  IF position('FOR UPDATE' IN f.prosrc) < position('is_shop_primary_owner(target_shop, caller_id)' IN f.prosrc) THEN
    RAISE EXCEPTION 'dz23_pay_commissions: trava antes da autorização';
  END IF;

  IF NOT has_function_privilege('postgres', 'public.dz23_pay_commissions(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'dz23_pay_commissions: o dono perdeu o EXECUTE';
  END IF;

  -- fora o dono, só authenticated e service_role (nada de anon nem PUBLIC)
  SELECT array_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                   ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END)
    INTO acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   WHERE p.oid = 'public.dz23_pay_commissions(uuid[])'::regprocedure
     AND a.privilege_type = 'EXECUTE'
     AND a.grantee <> p.proowner;

  IF acl IS DISTINCT FROM ARRAY['authenticated', 'service_role'] THEN
    RAISE EXCEPTION 'dz23_pay_commissions: grants inesperados %', acl;
  END IF;
END $confere$;
