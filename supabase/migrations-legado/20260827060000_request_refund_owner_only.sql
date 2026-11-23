-- P1 (dinheiro real): request_refund era liberada a QUALQUER membro da loja.
-- Provado em transação revertida: o membro `professional` c97d5a49 (is_shop_staff=false,
-- is_shop_owner=false) da loja 95278d1d criou um reembolso de R$ 9.999,00 e o
-- lançamento negativo correspondente em financial_ledger_entries.
--
-- A própria RLS da tabela já dizia o contrário — `refunds: owners insert` e
-- `refunds: owners read` exigem is_shop_owner. Como a função é SECURITY DEFINER,
-- ela passava por cima da policy. Alinhando a função à policy que governa a mesma tabela.
-- Reversível: trocar is_shop_owner de volta por is_shop_member.

CREATE OR REPLACE FUNCTION public.request_refund(_shop_id uuid, _appointment_id uuid, _amount_cents integer, _reason text, _provider text DEFAULT 'manual'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  _refund_id uuid;
  _appt_shop uuid;
begin
 
-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_owner(_shop_id, auth.uid())) THEN
  RAISE EXCEPTION 'forbidden: apenas o dono da loja pode solicitar reembolso (loja %)', _shop_id USING ERRCODE = '42501';
END IF;
 if _amount_cents is null or _amount_cents <= 0 then
    raise exception 'invalid_amount';
  end if;

  if _appointment_id is not null then
    select shop_id into _appt_shop
    from public.appointments where id = _appointment_id;
    if _appt_shop is null then
      raise exception 'appointment_not_found';
    end if;
    if _appt_shop <> _shop_id then
      raise exception 'appointment_tenant_mismatch';
    end if;
  end if;

  insert into public.payment_refunds
    (shop_id, appointment_id, provider, amount_cents, reason, status, requested_by)
  values
    (_shop_id, _appointment_id, _provider, _amount_cents, _reason, 'requested', auth.uid())
  returning id into _refund_id;

  insert into public.financial_ledger_entries
    (shop_id, entry_type, amount_cents, source_table, source_id, description, recorded_by)
  values
    (_shop_id, 'refund', -_amount_cents, 'payment_refunds', _refund_id, _reason, auth.uid());

  insert into public.audit_logs
    (shop_id, actor_id, action, entity_type, entity_id, metadata)
  values
    (_shop_id, auth.uid(), 'refund.requested', 'payment_refunds', _refund_id,
     jsonb_build_object('amount_cents', _amount_cents, 'provider', _provider));

  return _refund_id;
end;
$function$


;
