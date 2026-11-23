-- =====================================================================
-- CATÁLOGO — GATE DE PRONTIDÃO (readiness)
--
-- Problema medido em produção: `barbaeragoias` estava PUBLICADA no catálogo,
-- no sitemap, e com `booking_enabled=true` — sem UM serviço ativo e sem UM
-- profissional ativo. `shop_ready_for_bookings` já dizia
-- {no_public_active_service,no_active_professional}, mas ninguém consultava.
-- Ou seja: o catálogo oferecia agendamento numa loja onde agendar é impossível.
--
-- Esta migration:
--  1. acrescenta LOCALIZAÇÃO aos critérios objetivos de prontidão;
--  2. cria a máquina de estados do catálogo (dz23_catalog_state);
--  3. faz `booking_enabled` da view do catálogo DEPENDER da prontidão real —
--     assim a UI não tem como oferecer um agendamento que não existe;
--  4. fecha o agendamento de visitante para loja não pronta, no servidor.
--
-- O que esta migration NÃO faz: esconder perfil não reivindicado. Perfil
-- UNCLAIMED pode aparecer conforme a política do catálogo — com o selo
-- "Perfil ainda não reivindicado" e o CTA de reivindicação, que já existem.
-- =====================================================================

-- 1) Prontidão: os 7 critérios objetivos (o 7º, localização, faltava).
CREATE OR REPLACE FUNCTION public.shop_ready_for_bookings(_shop_id uuid)
RETURNS TABLE(ready boolean, missing text[])
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_missing text[] := '{}';
  v_name text; v_slug text; v_bh jsonb; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
  v_address text; v_city text;
begin
  select s.name, s.slug, s.business_hours, s.plan_status, s.bookings_enabled, s.address, s.city
    into v_name, v_slug, v_bh, v_plan_status, v_bookings_enabled, v_address, v_city
  from public.shops s where s.id = _shop_id;

  if not found then
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; return next; return;
  end if;

  if v_name is null or length(trim(v_name)) < 2 then
    v_missing := array_append(v_missing, 'business_not_configured');
  end if;
  -- LOCALIZAÇÃO: sem endereço nem cidade não há como o cliente chegar.
  if coalesce(nullif(btrim(v_address),''), nullif(btrim(v_city),'')) is null then
    v_missing := array_append(v_missing, 'no_location');
  end if;
  if v_plan_status <> 'active' then
    v_missing := array_append(v_missing, 'plan_not_active');
  end if;
  if not coalesce(v_bookings_enabled, false) then
    v_missing := array_append(v_missing, 'bookings_disabled');
  end if;
  if v_slug is null or v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' then
    v_missing := array_append(v_missing, 'invalid_slug');
  end if;
  if not exists (
    select 1 from public.services sv
    where sv.shop_id = _shop_id and sv.active = true and sv.public_visible = true
  ) then
    v_missing := array_append(v_missing, 'no_public_active_service');
  end if;
  if not exists (
    select 1 from public.professionals p
    where p.shop_id = _shop_id and p.active = true
  ) then
    v_missing := array_append(v_missing, 'no_active_professional');
  end if;
  if (v_bh is null or v_bh = '{}'::jsonb)
     and not exists (
       select 1 from public.professional_regular_schedule r
       join public.professionals p on p.id = r.professional_id
       where p.shop_id = _shop_id and p.active = true
     ) then
    v_missing := array_append(v_missing, 'no_valid_schedule');
  end if;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; return next;
end;
$function$;

-- Atalho booleano, para usar dentro de view e de policy sem TABLE().
CREATE OR REPLACE FUNCTION public.dz23_shop_ready_for_booking(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT r.ready FROM public.shop_ready_for_bookings(_shop_id) r), false);
$function$;
ALTER FUNCTION public.dz23_shop_ready_for_booking(uuid) OWNER TO supabase_admin;
GRANT EXECUTE ON FUNCTION public.dz23_shop_ready_for_booking(uuid) TO PUBLIC, anon, authenticated, service_role;

-- 2) Máquina de estados do catálogo. Um perfil vive em EXATAMENTE um estado.
--    PRE_REGISTERED  importado, ainda em revisão de proveniência
--    UNCLAIMED       liberado para aparecer no catálogo, ninguém reivindicou
--    CLAIMED         reivindicado: já existe tenant
--    VERIFIED        propriedade verificada
--    READY_FOR_BOOKING  passa nos 7 critérios objetivos
--    PUBLISHED       pronto E visível no marketplace
CREATE OR REPLACE FUNCTION public.dz23_catalog_state(_shop_id uuid DEFAULT NULL, _pre_registration_id uuid DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN _shop_id IS NULL AND _pre_registration_id IS NULL THEN NULL
    WHEN _shop_id IS NULL THEN (
      SELECT CASE
        WHEN p.claimed_shop_id IS NOT NULL THEN 'CLAIMED'
        WHEN p.catalog_visible AND p.provenance_status = 'APPROVED' THEN 'UNCLAIMED'
        ELSE 'PRE_REGISTERED'
      END
      FROM public.pre_registered_businesses p WHERE p.id = _pre_registration_id
    )
    ELSE (
      SELECT CASE
        WHEN s.marketplace_visible AND public.dz23_shop_ready_for_booking(s.id) THEN 'PUBLISHED'
        WHEN public.dz23_shop_ready_for_booking(s.id) THEN 'READY_FOR_BOOKING'
        WHEN EXISTS (SELECT 1 FROM public.pre_registered_businesses p
                      WHERE p.claimed_shop_id = s.id AND p.ownership_verified_at IS NOT NULL)
          OR s.claim_status = 'claimed' THEN 'VERIFIED'
        ELSE 'CLAIMED'
      END
      FROM public.shops s WHERE s.id = _shop_id
    )
  END;
$function$;
ALTER FUNCTION public.dz23_catalog_state(uuid, uuid) OWNER TO supabase_admin;
GRANT EXECUTE ON FUNCTION public.dz23_catalog_state(uuid, uuid) TO PUBLIC, anon, authenticated, service_role;

-- 3) `booking_enabled` do catálogo passa a exigir prontidão REAL.
--    Antes bastava a flag `bookings_enabled` da loja — que nasce `true` por
--    DEFAULT. Agora a view só declara agendamento disponível quando os 7
--    critérios objetivos passam, então a interface não tem como oferecer um
--    agendamento impossível. `security_invoker=false, security_barrier=true`
--    preservados (é assim que a view já era).
CREATE OR REPLACE VIEW public.barber_catalog_profiles
WITH (security_invoker = false, security_barrier = true) AS
SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
    COALESCE(s.description, p.description) AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN p.provenance_status = 'APPROVED'::text THEN COALESCE(s.phone, p.phone)
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.services
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', (svc.price * 100::numeric)::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM services svc
              WHERE svc.shop_id = s.id AND svc.active = true AND svc.public_visible = true), '[]'::jsonb)
        END AS services,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.opening_hours
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
    ( SELECT item.value ->> 'storage_path'::text
           FROM jsonb_array_elements(p.media) item(value)
          WHERE (item.value ->> 'storage_path'::text) IS NOT NULL AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND COALESCE(item.value ->> 'license_status'::text, item.value ->> 'provenance_status'::text) = 'APPROVED'::text AND (item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text AND upper(COALESCE(item.value ->> 'detected_brand'::text, ''::text)) <> 'APPBARBER'::text AND lower(COALESCE(item.value ->> 'storage_path'::text, ''::text)) !~~ '%appbarber%'::text
         LIMIT 1) AS image_path,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN 'UNCLAIMED'::text
            WHEN p.ownership_verified_at IS NOT NULL AND s.claim_status = 'claimed'::text THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    p.status = 'PUBLISHED'::text AS published,
    p.claimed_shop_id IS NOT NULL AND s.bookings_enabled = true AND s.marketplace_visible = true AND s.plan_status = 'active'::text AND public.dz23_shop_ready_for_booking(s.id) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
    COALESCE(s.latitude, p.latitude) AS latitude,
    COALESCE(s.longitude, p.longitude) AS longitude,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', COALESCE(item.value ->> 'nome'::text, item.value ->> 'name'::text), 'specialty', COALESCE(item.value ->> 'specialty'::text, item.value ->> 'especialidade'::text))) AS jsonb_agg
               FROM jsonb_array_elements(p.professionals) item(value)
              WHERE NULLIF(btrim(COALESCE(item.value ->> 'nome'::text, item.value ->> 'name'::text)), ''::text) IS NOT NULL), '[]'::jsonb)
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                    CASE
                        WHEN lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM professionals pro
              WHERE pro.shop_id = s.id AND pro.active = true), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.payment_methods
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.amenities
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.social_links
            ELSE '[]'::jsonb
        END AS social_links,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.website_url
        END AS website_url
   FROM pre_registered_businesses p
     LEFT JOIN shops s ON s.id = p.claimed_shop_id
  WHERE p.catalog_visible = true AND p.catalog_classification = 'READY_FOR_CATALOG'::text AND p.provenance_status = 'APPROVED'::text AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text]))
UNION ALL
 SELECT s.id AS profile_id,
    NULL::uuid AS pre_registration_id,
    s.id AS shop_id,
    s.slug,
    s.name,
    s.description,
    s.address,
    NULL::text AS neighborhood,
    s.city,
    s.state,
    s.phone,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', (svc.price * 100::numeric)::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM services svc
          WHERE svc.shop_id = s.id AND svc.active = true AND svc.public_visible = true), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    s.bookings_enabled = true AND public.dz23_shop_ready_for_booking(s.id) AS booking_enabled,
    true AS seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                CASE
                    WHEN lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM professionals pro
          WHERE pro.shop_id = s.id AND pro.active = true), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url
   FROM shops s
  WHERE s.marketplace_visible = true AND s.plan_status = 'active'::text AND s.claim_status = 'claimed'::text AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND NOT (EXISTS ( SELECT 1
           FROM pre_registered_businesses p
          WHERE p.claimed_shop_id = s.id));

REVOKE ALL ON public.barber_catalog_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.barber_catalog_profiles TO anon, authenticated, service_role;

-- 4) Agendamento de visitante recusa loja não pronta, com motivo próprio
--    ('shop_not_ready_for_booking') em vez de 'shop_not_found'.
CREATE OR REPLACE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- 3b) PRONTIDÃO REAL. Estar visível no marketplace não é o mesmo que estar
  -- pronta para atender: `bookings_enabled` nasce true por DEFAULT, e havia loja
  -- publicada sem UM serviço e sem UM profissional. Aqui a recusa é explícita e
  -- honesta, em vez de deixar o visitante descobrir no meio do fluxo.
  if not public.dz23_shop_ready_for_booking(_shop_id) then
    return query select false, null::uuid, null::uuid, 'shop_not_ready_for_booking'::text; return;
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
