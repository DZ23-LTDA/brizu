-- Desfaz 20261124003373 (comissão e cancelamento só do próprio).
-- ATENÇÃO: reabre as falhas. A equipe volta a ler a comissão de todos os colegas e o profissional volta a cancelar o
-- atendimento de qualquer um. O app novo pede brizu_comissao_dos_profissionais: volte o app antes.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.cancel_appointment(_appointment_id uuid, _reason text DEFAULT NULL::text)
RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare
  _shop uuid;
  _client uuid;
  _agendado_por uuid;
  _status text;
  _equipe boolean := false;
begin
  -- 1ª leitura sem trava, só para autorizar
  select a.shop_id, a.client_id, a.agendado_por into _shop, _client, _agendado_por
  from public.appointments a where a.id = _appointment_id;

  if _shop is null then
    return query select false, 'appointment_not_found'::text; return;
  end if;

  if coalesce(auth.role(), '') = 'service_role' then
    null; -- servidor (Sofia, WhatsApp, link com token): age a pedido do cliente
  elsif auth.uid() is not null and public.is_shop_member(_shop, auth.uid()) then
    _equipe := true; -- dono ou membro da loja
  elsif public.eh_agendamento_do_usuario(_client, _agendado_por) then
    null; -- o cliente (dono da ficha ou quem agendou logado) cancelando
  else
    return query select false, 'forbidden'::text; return;
  end if;

  select a.status::text, a.client_id, a.agendado_por into _status, _client, _agendado_por
  from public.appointments a where a.id = _appointment_id
  for update;

  -- o cliente é reconferido com a linha presa (a ficha ou quem agendou podem
  -- ter mudado entre a 1ª leitura e a trava), como na remarcação
  if coalesce(auth.role(), '') <> 'service_role' and not _equipe
     and not public.eh_agendamento_do_usuario(_client, _agendado_por) then
    return query select false, 'forbidden'::text; return;
  end if;

  if _status = 'canceled' then
    return query select true, 'already_canceled'::text; return;
  end if;
  if _status not in ('pending', 'confirmed') then
    return query select false, 'already_closed'::text; return;
  end if;

  -- o gatilho de status lê isto: aviso ao cliente só quando a equipe cancela
  perform set_config('brizu.avisar_cliente', case when _equipe then 'on' else 'off' end, true);

  update public.appointments
  set status = 'canceled',
      notes = coalesce(notes, '') || case when _reason is null then '' else E'\n[cancel] ' || _reason end,
      updated_at = now()
  where id = _appointment_id
    and status in ('pending', 'confirmed');
  if not found then
    return query select false, 'already_closed'::text; return;
  end if;
  return query select true, null::text;
exception when others then
  raise warning 'cancel_appointment falhou: %', sqlstate;
  return query select false, 'internal_error'::text;
end; $$;

CREATE OR REPLACE FUNCTION public.politica_de_cancelamento_do_agendamento(_appointment_id uuid)
RETURNS TABLE(cobra boolean, percentual integer, valor numeric, horas_ate_o_horario integer, janela_gratuita_horas integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _shop uuid; _client uuid; _agendado_por uuid; _preco numeric; _inicio timestamptz;
  _uid uuid := auth.uid();
  _p record;
  _horas numeric;
  _pct integer := 0;
BEGIN
  SELECT shop_id, client_id, agendado_por, coalesce(price, 0), starts_at
    INTO _shop, _client, _agendado_por, _preco, _inicio
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN RETURN; END IF;

  -- Mesma autorização de cancel_appointment: quem não pode cancelar não vê.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;
  ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por) THEN
    NULL;
  ELSE
    RETURN;
  END IF;

  _horas := extract(epoch FROM (_inicio - now())) / 3600.0;

  SELECT * INTO _p FROM public.barber_cancellation_policies
   WHERE shop_id = _shop LIMIT 1;

  IF _p IS NULL OR NOT coalesce(_p.enabled, false) THEN
    RETURN QUERY SELECT false, 0, 0::numeric, floor(_horas)::integer, NULL::integer;
    RETURN;
  END IF;

  IF _horas >= coalesce(_p.free_window_hours, 0) THEN
    _pct := 0;
  ELSIF _horas >= coalesce(_p.partial_window_hours, 0) THEN
    _pct := coalesce(_p.partial_percent, 0);
  ELSE
    _pct := coalesce(_p.no_show_percent, _p.partial_percent, 0);
  END IF;

  RETURN QUERY SELECT
    _pct > 0,
    _pct,
    round(_preco * _pct / 100.0, 2),
    floor(_horas)::integer,
    _p.free_window_hours;
END;
$$;

DROP FUNCTION private.brizu_equipe_do_atendimento(uuid, uuid);
DROP FUNCTION public.brizu_comissao_dos_profissionais(uuid);
COMMENT ON COLUMN public.professionals.commission_pct IS NULL;
REVOKE SELECT (id, shop_id, user_id, name, specialty, photo_url, active, created_at, updated_at)
  ON TABLE public.professionals FROM authenticated;
GRANT SELECT ON TABLE public.professionals TO authenticated;
COMMIT;

NOTIFY pgrst, 'reload schema';
