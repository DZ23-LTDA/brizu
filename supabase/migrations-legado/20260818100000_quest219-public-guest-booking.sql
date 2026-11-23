-- ============================================================
-- Migration quest219 — PUBLIC GUEST BOOKING (server-authority)
-- Missão DZ23_QUEST_BACKEND_COMPLETION_V1 §13-16:
--   * booking público sem login (guest), PII nunca em URL/log;
--   * preço e duração com autoridade do servidor (services);
--   * idempotência via idempotency_keys (scope public_booking);
--   * conflito tipado (slot_taken / professional_busy_google_calendar);
--   * double booking bloqueado por advisory lock + checks + constraint
--     appointments_no_overlap como backstop final.
-- Forward-only. Rollback: supabase/rollbacks/quest219.rollback.sql
-- ============================================================

create or replace function public.book_appointment_guest(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _guest_name text,
  _guest_phone text,
  _guest_email text default null,
  _notes text default null,
  _idempotency_key text default null
) returns table(ok boolean, appointment_id uuid, client_id uuid, error text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  _svc record;
  _client uuid;
  _appt uuid;
  _idem record;
  _expected_min int;
begin
  -- 1) Normalização de PII do guest (tratada só aqui; nunca logada).
  _guest_name := nullif(trim(coalesce(_guest_name, '')), '');
  _guest_phone := nullif(regexp_replace(coalesce(_guest_phone, ''), '[^\d+]', '', 'g'), '');
  if _guest_name is null or length(_guest_name) < 2 then
    return query select false, null::uuid, null::uuid, 'guest_name_invalid'::text; return;
  end if;
  if _guest_phone is null or length(_guest_phone) < 8 then
    return query select false, null::uuid, null::uuid, 'guest_phone_invalid'::text; return;
  end if;

  -- 2) Idempotência: replay dentro da validade devolve a MESMA resposta.
  if _idempotency_key is not null then
    select i.response_body into _idem
    from public.idempotency_keys i
    where i.key = _idempotency_key
      and i.scope = 'public_booking'
      and (i.expires_at is null or i.expires_at > now())
    limit 1;
    if found and _idem.response_body is not null then
      return query
        select coalesce((_idem.response_body ->> 'ok')::boolean, false),
               nullif(_idem.response_body ->> 'appointment_id', '')::uuid,
               nullif(_idem.response_body ->> 'client_id', '')::uuid,
               _idem.response_body ->> 'error';
      return;
    end if;
  end if;

  -- 3) Gate READY_TO_RECEIVE_BOOKINGS (server-authority): loja ativa e visível.
  if not exists (
    select 1 from public.shops
    where id = _shop_id and marketplace_visible = true and plan_status = 'active'
  ) then
    return query select false, null::uuid, null::uuid, 'shop_not_found'::text; return;
  end if;

  -- 4) Serviço: preço e duração vêm DO SERVIDOR — o cliente nunca os fornece.
  select s.price, s.duration_minutes into _svc
  from public.services s
  where s.id = _service_id and s.shop_id = _shop_id and s.active = true;
  if not found then
    return query select false, null::uuid, null::uuid, 'service_not_found'::text; return;
  end if;

  -- 5) Janela válida: futuro, duração exata do serviço, horizonte de 90 dias.
  if _starts_at <= now() or _ends_at <= _starts_at then
    return query select false, null::uuid, null::uuid, 'invalid_window'::text; return;
  end if;
  _expected_min := round(extract(epoch from (_ends_at - _starts_at)) / 60)::int;
  if _expected_min <> _svc.duration_minutes then
    return query select false, null::uuid, null::uuid, 'duration_mismatch'::text; return;
  end if;
  if _starts_at > now() + interval '90 days' then
    return query select false, null::uuid, null::uuid, 'booking_too_far_ahead'::text; return;
  end if;

  -- 6) Profissional ativo da loja.
  if not exists (
    select 1 from public.professionals
    where id = _professional_id and shop_id = _shop_id and active = true
  ) then
    return query select false, null::uuid, null::uuid, 'professional_required'::text; return;
  end if;

  -- 7) Concorrência: trava por profissional + verificações + constraint backstop.
  perform pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  if exists (
    select 1 from public.appointments
    where professional_id = _professional_id
      and status not in ('canceled', 'no_show')
      and tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) then
    return query select false, null::uuid, null::uuid, 'slot_taken'::text; return;
  end if;

  if exists (
    select 1 from public.appointment_holds h
    where h.professional_id = _professional_id
      and h.expires_at > now()
      and tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) then
    return query select false, null::uuid, null::uuid, 'slot_taken'::text; return;
  end if;

  if exists (
    select 1 from public.barber_schedule_blocks b
    where b.professional_id = _professional_id
      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) then
    return query select false, null::uuid, null::uuid, 'slot_taken'::text; return;
  end if;

  if exists (
    select 1 from public.calendar_busy_blocks c
    where c.professional_id = _professional_id
      and c.start_time < _ends_at and c.end_time > _starts_at
  ) then
    return query select false, null::uuid, null::uuid, 'professional_busy_google_calendar'::text; return;
  end if;

  -- 8) Cliente guest: dedup por telefone dentro do tenant (PII fica no banco).
  select c.id into _client
  from public.clients c
  where c.shop_id = _shop_id and c.phone = _guest_phone and c.auth_user_id is null
  order by c.created_at
  limit 1;

  if _client is null then
    insert into public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    values (_shop_id, _guest_name, _guest_phone, nullif(trim(coalesce(_guest_email, '')), ''), null, null)
    returning id into _client;
  else
    if nullif(trim(coalesce(_guest_email, '')), '') is not null then
      update public.clients
      set email = nullif(trim(_guest_email), ''), updated_at = now()
      where id = _client and email is null;
    end if;
  end if;

  -- 9) Agendamento: status pending (confirmação é fluxo do lojista).
  insert into public.appointments
    (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  values
    (_shop_id, _professional_id, _service_id, _client, _starts_at, _ends_at,
     'pending', _svc.price, nullif(trim(coalesce(_notes, '')), ''))
  returning id into _appt;

  -- 10) Auditoria de idempotência da mutação crítica.
  if _idempotency_key is not null then
    insert into public.idempotency_keys (key, scope, response_status, response_body, expires_at)
    values (
      _idempotency_key, 'public_booking', 200,
      jsonb_build_object('ok', true, 'appointment_id', _appt, 'client_id', _client, 'error', null),
      now() + interval '24 hours'
    )
    on conflict (key) do nothing;
  end if;

  return query select true, _appt, _client, null::text;
  return;

exception
  when unique_violation or exclusion_violation then
    -- Backstop: appointments_no_overlap venceu a corrida entre transações.
    return query select false, null::uuid, null::uuid, 'slot_taken'::text;
    return;
end;
$function$;

-- Execução somente via service_role (a rota pública usa supabaseAdmin).
revoke all on function public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text)
  to service_role;
