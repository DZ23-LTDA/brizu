-- Avisos pós-transição do agendamento na MESMA transação da mudança de status
-- (correção 4, parte 2, do diagnóstico de desemaranho).
--
-- Antes: a tela da Agenda mudava o status e DEPOIS chamava, uma a uma, o aviso
-- de WhatsApp ao cliente e a oferta da vaga para a lista de espera. Falha no
-- meio (rede, aba fechada) perdia o efeito; repetir o comando não o refazia
-- (o cancelamento já constava). E cancelamento feito por outro caminho (link do
-- cliente, Sofia, WhatsApp) nunca oferecia a vaga.
--
-- Agora o gatilho `emit_appointment_event`, que já enfileirava `realtime`,
-- `google_sync` e `push` em `outbox_events`, enfileira também:
--   - `whatsapp` (aviso ao cliente) quando a EQUIPE cancela ou confirma —
--     cancelamento pedido pelo próprio cliente (app, link, Sofia, WhatsApp) não
--     gera aviso de "seu agendamento foi cancelado" para quem acabou de cancelar;
--     confirmação junto com check-in (chegada) também não;
--   - `lista_espera` (oferta da vaga) em TODO cancelamento de um horário em aberto.
-- O consumidor do outbox (cron `barber-outbox-process`) entrega com nova
-- tentativa (o gatilho insere uma linha por evento e canal).
--
-- Quem iniciou o cancelamento: `cancel_appointment` grava, só para a transação,
-- `brizu.avisar_cliente` = 'on' (equipe) ou 'off' (cliente / servidor a pedido
-- do cliente). Mudança de status feita direto pela equipe (UPDATE do painel)
-- não passa pelo RPC e fica com o padrão 'on'.
begin;

create or replace function public.emit_appointment_event()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
DECLARE
  ev_type domain_event_type;
  src text;
  correlation uuid;
  ev_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    ev_type := 'APPOINTMENT_CREATED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' AND OLD.status <> NEW.status THEN
    ev_type := 'APPOINTMENT_STATUS_CHANGED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' THEN
    -- escrita de contabilidade (sync_status, last_synced_at) não é evento de
    -- negócio: sem esta guarda o handler do Google realimentava a fila sem fim
    IF (NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at)
       AND (NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at)
       AND (NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id)
       AND (NEW.service_id IS NOT DISTINCT FROM OLD.service_id)
       AND (NEW.client_id IS NOT DISTINCT FROM OLD.client_id)
       AND (NEW.price IS NOT DISTINCT FROM OLD.price)
       AND (NEW.notes IS NOT DISTINCT FROM OLD.notes)
    THEN
      RETURN NEW;
    END IF;
    ev_type := 'APPOINTMENT_UPDATED';
    src := COALESCE(NEW.source, 'web');
  ELSE
    RETURN NEW;
  END IF;

  correlation := gen_random_uuid();

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload
  ) VALUES (
    NEW.shop_id, 'appointment', NEW.id, ev_type, NEW.version, src, correlation,
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'professional_id', NEW.professional_id,
      'service_id', NEW.service_id,
      'starts_at', NEW.starts_at,
      'ends_at', NEW.ends_at,
      'status', NEW.status,
      'client_id', NEW.client_id,
      'google_event_id', NEW.google_event_id,
      'version', NEW.version
    )
  ) RETURNING id INTO ev_id;

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'realtime', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'shop_id', NEW.shop_id, 'event_type', ev_type::text));

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'google_sync', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'push', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));

  IF ev_type = 'APPOINTMENT_STATUS_CHANGED' THEN
    -- aviso ao cliente: só quando a equipe muda (padrão 'on'); confirmação na
    -- chegada (check-in) não avisa
    IF coalesce(nullif(current_setting('brizu.avisar_cliente', true), ''), 'on') <> 'off'
       AND NEW.client_id IS NOT NULL
       AND (NEW.status = 'canceled'
            OR (NEW.status = 'confirmed' AND NEW.checked_in_at IS NULL)) THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'whatsapp', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'client_id', NEW.client_id,
          'starts_at', NEW.starts_at,
          'status', NEW.status
        ));
    END IF;
    -- vaga aberta por qualquer cancelamento de um horário em aberto
    IF NEW.status = 'canceled' AND OLD.status IN ('pending', 'confirmed') THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'lista_espera', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'slot_start', NEW.starts_at,
          'slot_end', NEW.ends_at,
          'service_id', NEW.service_id,
          'professional_id', NEW.professional_id
        ));
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

create or replace function public.cancel_appointment(_appointment_id uuid, _reason text default null::text)
returns table(ok boolean, error text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  _shop uuid;
  _client uuid;
  _status text;
  _equipe boolean := false;
begin
  -- 1ª leitura sem trava, só para autorizar
  select a.shop_id, a.client_id into _shop, _client
  from public.appointments a where a.id = _appointment_id;

  if _shop is null then
    return query select false, 'appointment_not_found'::text; return;
  end if;

  if coalesce(auth.role(), '') = 'service_role' then
    null; -- servidor (Sofia, WhatsApp, link com token): age a pedido do cliente
  elsif auth.uid() is not null and public.is_shop_member(_shop, auth.uid()) then
    _equipe := true; -- dono ou membro da loja
  elsif auth.uid() is not null and _client is not null and exists (
      select 1 from public.clients c
      where c.id = _client
        and (c.user_id = auth.uid() or c.auth_user_id = auth.uid())
  ) then
    null; -- o cliente cancelando o próprio agendamento
  else
    return query select false, 'forbidden'::text; return;
  end if;

  select a.status::text into _status
  from public.appointments a where a.id = _appointment_id
  for update;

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

revoke all on function public.cancel_appointment(uuid, text) from public, anon;
grant execute on function public.cancel_appointment(uuid, text) to authenticated, service_role;

commit;
