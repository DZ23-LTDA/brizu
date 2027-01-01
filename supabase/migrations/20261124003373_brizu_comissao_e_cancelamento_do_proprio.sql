-- O profissional vê só a própria comissão e cancela só o próprio atendimento (auditoria de 25/12, V26).
--
-- Antes:
--   * a política "Pro: members read" abre professionals à equipe inteira, e o SELECT era da tabela toda: qualquer
--     pessoa da equipe lia, com um GET, o percentual de comissão (commission_pct) de todos os colegas;
--   * cancel_appointment aceitava qualquer membro do estabelecimento: o profissional cancelava o atendimento de um
--     colega sabendo só o identificador, e o cliente recebia o aviso.
-- Agora:
--   * commission_pct não é lida pela API. A tela Profissionais já a recebe de list_professionals_admin (dona e
--     administração); a Sofia passa a pedir public.brizu_comissao_dos_profissionais, que devolve todas para dona e
--     administração e, para o profissional, só a dele. Gerência e recepção já não a viam em tela nenhuma;
--   * cancelam a gestão, a recepção e o profissional do PRÓPRIO atendimento; o cliente, como antes. A prévia da multa
--     (politica_de_cancelamento_do_agendamento) segue a mesma régua: quem não pode cancelar não a vê.
-- A gravação de commission_pct não muda (políticas e funções de professionals como estavam).
-- Rollback: docs/deploy/rollback/20261124003373-desfaz-comissao-e-cancelamento-do-proprio.sql (reabre as duas).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── comissão ────────────────────────────────────────────────────────────────
REVOKE SELECT ON TABLE public.professionals FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, shop_id, user_id, name, specialty, photo_url, active, created_at, updated_at)
  ON TABLE public.professionals TO authenticated;
COMMENT ON COLUMN public.professionals.commission_pct IS
  'Percentual de comissão. Fora da leitura pela API (20261124003373): list_professionals_admin para dona e administração; brizu_comissao_dos_profissionais devolve ao profissional só a dele.';

CREATE FUNCTION public.brizu_comissao_dos_profissionais(_shop_id uuid)
RETURNS TABLE(professional_id uuid, commission_pct numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT p.id, p.commission_pct
    FROM public.professionals AS p
   WHERE p.shop_id = _shop_id
     AND (public.is_shop_owner(_shop_id, auth.uid()) OR public.owns_professional_record(p.id));
$$;
COMMENT ON FUNCTION public.brizu_comissao_dos_profissionais(uuid) IS
  'Percentual de comissão: todos para dona e administração, só o próprio para o profissional, nada para os demais (20261124003373).';
REVOKE ALL ON FUNCTION public.brizu_comissao_dos_profissionais(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_comissao_dos_profissionais(uuid) TO authenticated, service_role;

-- ── cancelamento ────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_equipe_do_atendimento(_shop_id uuid, _professional_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT public.is_shop_staff(_shop_id, auth.uid())
      OR EXISTS (SELECT 1 FROM public.professionals AS p
                  WHERE p.id = _professional_id AND p.shop_id = _shop_id
                    AND public.owns_professional_record(p.id));
$$;
COMMENT ON FUNCTION private.brizu_equipe_do_atendimento(uuid, uuid) IS
  'Quem da equipe mexe neste atendimento: gestão e recepção em todos, o profissional só no próprio (20261124003373).';
REVOKE ALL ON FUNCTION private.brizu_equipe_do_atendimento(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a versão vigente (20261124002330), com a régua acima no lugar de "qualquer membro"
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
  _profissional uuid;
  _status text;
  _equipe boolean := false;
begin
  -- 1ª leitura sem trava, só para autorizar
  select a.shop_id, a.client_id, a.agendado_por, a.professional_id into _shop, _client, _agendado_por, _profissional
  from public.appointments a where a.id = _appointment_id;

  if _shop is null then
    return query select false, 'appointment_not_found'::text; return;
  end if;

  if coalesce(auth.role(), '') = 'service_role' then
    null; -- servidor (Sofia, WhatsApp, link com token): age a pedido do cliente
  elsif auth.uid() is not null and private.brizu_equipe_do_atendimento(_shop, _profissional) then
    _equipe := true; -- gestão, recepção ou o profissional do próprio atendimento
  elsif public.eh_agendamento_do_usuario(_client, _agendado_por) then
    null; -- o cliente (dono da ficha ou quem agendou logado) cancelando
  else
    return query select false, 'forbidden'::text; return;
  end if;

  select a.status::text, a.client_id, a.agendado_por, a.professional_id into _status, _client, _agendado_por, _profissional
  from public.appointments a where a.id = _appointment_id
  for update;

  -- o cliente é reconferido com a linha presa (a ficha ou quem agendou podem
  -- ter mudado entre a 1ª leitura e a trava), como na remarcação
  if coalesce(auth.role(), '') <> 'service_role' and not _equipe
     and not public.eh_agendamento_do_usuario(_client, _agendado_por) then
    return query select false, 'forbidden'::text; return;
  end if;
  -- a equipe também: o atendimento pode ter passado para um colega entre a 1ª leitura e a trava
  if _equipe and not private.brizu_equipe_do_atendimento(_shop, _profissional) then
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

-- idem
CREATE OR REPLACE FUNCTION public.politica_de_cancelamento_do_agendamento(_appointment_id uuid)
RETURNS TABLE(cobra boolean, percentual integer, valor numeric, horas_ate_o_horario integer, janela_gratuita_horas integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _shop uuid; _client uuid; _agendado_por uuid; _profissional uuid; _preco numeric; _inicio timestamptz;
  _uid uuid := auth.uid();
  _p record;
  _horas numeric;
  _pct integer := 0;
BEGIN
  SELECT shop_id, client_id, agendado_por, professional_id, coalesce(price, 0), starts_at
    INTO _shop, _client, _agendado_por, _profissional, _preco, _inicio
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN RETURN; END IF;

  -- Mesma autorização de cancel_appointment: quem não pode cancelar não vê.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF _uid IS NOT NULL AND private.brizu_equipe_do_atendimento(_shop, _profissional) THEN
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

DO $prova$
BEGIN
  IF has_column_privilege('authenticated', 'public.professionals', 'commission_pct', 'SELECT')
     OR has_any_column_privilege('anon', 'public.professionals', 'SELECT') THEN
    RAISE EXCEPTION '20261124003373: a API ainda lê a comissão';
  END IF;
  IF NOT (has_column_privilege('authenticated', 'public.professionals', 'name', 'SELECT')
      AND has_table_privilege('service_role', 'public.professionals', 'SELECT')) THEN
    RAISE EXCEPTION '20261124003373: a equipe ou o servidor perdeu a leitura de professionals';
  END IF;
END $prova$;

COMMIT;

NOTIFY pgrst, 'reload schema';
