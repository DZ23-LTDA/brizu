-- Desfaz a 20261124003200 (preço e duração por profissional, "a partir de").
-- PERDE: os preços e durações próprios, o "a partir de" e a marca de valor a confirmar. O preço já gravado em cada
-- atendimento fica. Antes de rodar, veja o que se perde:
--   SELECT count(*) FROM public.professional_services WHERE price IS NOT NULL OR duration_minutes IS NOT NULL;
--   SELECT count(*) FROM public.services WHERE preco_tipo <> 'fixo';
--   SELECT count(*) FROM public.appointments WHERE preco_a_confirmar AND status IN ('pending', 'confirmed');
-- Com atendimento em aberto a confirmar, este arquivo RECUSA e nada muda.
-- Os eventos 'preco' do histórico saem: a lista de eventos anterior não os aceita.
-- Se alguma contagem não for zero, guarde antes, no psql, fora do banco (e só então rode este arquivo):
--   \copy (SELECT shop_id, professional_id, service_id, price, duration_minutes FROM public.professional_services WHERE price IS NOT NULL OR duration_minutes IS NOT NULL) TO 'f1-valores-proprios.csv' CSV HEADER
--   \copy (SELECT id, shop_id, preco_tipo FROM public.services WHERE preco_tipo <> 'fixo') TO 'f1-tipos-de-preco.csv' CSV HEADER
--   \copy (SELECT * FROM public.appointment_status_history WHERE evento = 'preco') TO 'f1-eventos-de-preco.csv' CSV HEADER
BEGIN;
SET LOCAL lock_timeout = '5s';

-- sem a marca, um atendimento em aberto concluiria com o valor provisório (receita e comissão erradas): a equipe
-- fixa o valor final antes. A trava impede que nasça outro entre a conferência e o DROP COLUMN.
LOCK TABLE public.appointments IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  _n bigint;
BEGIN
  SELECT count(*) INTO _n FROM public.appointments WHERE preco_a_confirmar AND status IN ('pending', 'confirmed');
  IF _n > 0 THEN
    RAISE EXCEPTION '% atendimento(s) com valor a confirmar: fixe o valor final (ou cancele) antes de desfazer', _n;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.dz23_validate_public_booking(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(reason text, authoritative_price numeric, authoritative_duration_minutes integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _timezone text;
  _service record;
  _hours record;
  _local_start timestamp without time zone;
  _local_end timestamp without time zone;
  _open_local timestamp without time zone;
  _close_local timestamp without time zone;
  _break_start_local timestamp without time zone;
  _break_end_local timestamp without time zone;
  _weekday smallint;
BEGIN
  SELECT sh.timezone
  INTO _timezone
  FROM public.shops sh
  WHERE sh.id = _shop_id
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  FOR KEY SHARE;

  IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN
    RETURN QUERY SELECT 'shop_not_ready_for_booking'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names tz WHERE tz.name = _timezone
  ) THEN
    RETURN QUERY SELECT 'shop_timezone_invalid'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  SELECT sv.price, sv.duration_minutes
  INTO _service
  FROM public.services sv
  WHERE sv.id = _service_id
    AND sv.shop_id = _shop_id
    AND sv.active = true
    AND sv.public_visible = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'service_not_found'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professionals p
  WHERE p.id = _professional_id
    AND p.shop_id = _shop_id
    AND p.active = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_required'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professional_services ps
  WHERE ps.shop_id = _shop_id
    AND ps.professional_id = _professional_id
    AND ps.service_id = _service_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_service_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL
     OR _starts_at <= now() OR _ends_at <= _starts_at
     OR _starts_at > now() + interval '90 days' THEN
    RETURN QUERY SELECT 'invalid_window'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  -- Compare the exact instant: rounding minutes accepts +/-29 seconds of
  -- client-controlled duration and violates the authoritative service window.
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _service.duration_minutes)) THEN
    RETURN QUERY SELECT 'duration_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _local_start := _starts_at AT TIME ZONE _timezone;
  _local_end := _ends_at AT TIME ZONE _timezone;
  _weekday := extract(dow FROM _local_start)::smallint;

  SELECT bh.opens_at, bh.closes_at, bh.break_start, bh.break_end, bh.closed
  INTO _hours
  FROM public.business_hours bh
  WHERE bh.shop_id = _shop_id AND bh.weekday = _weekday
  FOR KEY SHARE;

  -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente, como no motor
  IF NOT FOUND OR _hours.closed OR _hours.opens_at IS NULL OR _hours.closes_at IS NULL
     OR (floor(extract(epoch FROM _hours.closes_at) / 60) = floor(extract(epoch FROM _hours.opens_at) / 60)
         AND floor(extract(epoch FROM _hours.closes_at) / 60) <> 0) THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _open_local := date_trunc('day', _local_start) + _hours.opens_at;
  _close_local := date_trunc('day', _local_start) + _hours.closes_at;
  IF _hours.closes_at <= _hours.opens_at THEN
    _close_local := _close_local + interval '1 day';
  END IF;

  IF _local_start < _open_local OR _local_end > _close_local THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _hours.break_start IS NOT NULL AND _hours.break_end IS NOT NULL THEN
    _break_start_local := date_trunc('day', _local_start) + _hours.break_start;
    IF _hours.break_start < _hours.opens_at THEN
      _break_start_local := _break_start_local + interval '1 day';
    END IF;
    _break_end_local := date_trunc('day', _local_start) + _hours.break_end;
    IF _hours.break_end <= _hours.break_start OR _hours.break_end < _hours.opens_at THEN
      _break_end_local := _break_end_local + interval '1 day';
    END IF;
    IF _local_start < _break_end_local AND _local_end > _break_start_local THEN
      RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
      RETURN;
    END IF;
  END IF;

  RETURN QUERY SELECT NULL::text, _service.price, _service.duration_minutes;
END;
$function$;

CREATE OR REPLACE FUNCTION public.book_appointment_any_professional_admin(_shop_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _pro record; _res record; _algum_reservado boolean := false; _algum_google boolean := false;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 -- o MESMO cliente com pagamento online em andamento nesse horário (com
  -- qualquer profissional): não marca outro profissional por cima, senão ele
  -- fica com dois atendimentos no mesmo horário quando o pagamento concluir
  -- (auditoria DeepSeek da 20261124002315)
  -- (horário inválido segue para a validação de sempre, na função de dentro)
  IF _starts_at IS NOT NULL AND _ends_at IS NOT NULL AND _ends_at > _starts_at THEN
    IF EXISTS (
      SELECT 1 FROM public.appointment_holds h
       WHERE h.shop_id = _shop_id
         AND h.client_id = _client_id
         AND h.expires_at > clock_timestamp()
         AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
    END IF;
  END IF;
 FOR _pro IN
    SELECT p.id FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
    ORDER BY random()
  LOOP
    -- um bloco por candidato: na recusa ele é desfeito e a trava do
    -- profissional sai junto (uma trava de profissional por vez, sem ciclo)
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_admin(
        _shop_id, _pro.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      );
      IF _res.ok THEN
        RETURN QUERY SELECT true, _res.appointment_id, _pro.id, NULL::text; RETURN;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0B15';
    EXCEPTION WHEN SQLSTATE 'P0B15' THEN
      NULL;
    END;
    -- horário com reserva de pagamento viva (20261124002310) neste
    -- profissional: tenta o próximo, como no ocupado
    IF _res.error NOT IN ('slot_taken','blocked','horario_reservado_pagamento','conflito_google') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _res.error; RETURN;
    END IF;
    _algum_reservado := _algum_reservado OR coalesce(_res.error, '') = 'horario_reservado_pagamento';
    -- conflito com a agenda do Google (20261124002320): tenta o próximo; a
    -- versão "qualquer profissional" não confirma por cima do Google
    _algum_google := _algum_google OR coalesce(_res.error, '') = 'conflito_google';
  END LOOP;
  -- ninguém aceitou: se algum recusou por reserva de pagamento viva, a equipe
  -- fica sabendo disso (e não só "ocupado")
  IF _algum_reservado THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  IF _algum_google THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conflito_google'::text; RETURN;
  END IF;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END; $function$;

CREATE OR REPLACE FUNCTION public.brizu_agendar_com_pacote(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _client_package_id uuid, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _pac record;
  _res record;
  _restantes integer;
  _duracao integer;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _shop_id IS NULL OR _professional_id IS NULL OR _service_id IS NULL OR _client_id IS NULL
     OR _starts_at IS NULL OR _ends_at IS NULL OR _client_package_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  -- quem pode agendar nesta agenda: a MESMA regra do agendamento rápido
  -- (book_appointment_admin_authorized): dona, owner/admin/manager/reception, ou o
  -- profissional só na própria agenda. Antes, vínculo com a loja: o super_admin da
  -- plataforma passa no escopo, mas a reserva da equipe (book_appointment_admin,
  -- chamada aqui pela sessão) exige membro da loja; o caminho sem pacote
  -- (bookAppointmentAdmin) também confere is_shop_member antes. Mesma regra nos dois
  -- caminhos, recusada logo aqui (auditoria, rodada 9)
  IF public.is_shop_member(_shop_id, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END IF;
  BEGIN
    PERFORM public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- a duração é a do serviço cadastrado, conferida no banco (auditoria, rodada 3):
  -- um fim mais curto deixaria a agenda livre por cima do resto do serviço, um mais
  -- longo bloquearia horário à toa. Mesma comparação exata da reserva pública.
  SELECT s.duration_minutes INTO _duracao
    FROM public.services s WHERE s.id = _service_id AND s.shop_id = _shop_id;
  IF _duracao IS NULL OR _duracao <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SERVICO_INVALIDO');
  END IF;
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _duracao)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DURACAO_INVALIDA');
  END IF;

  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o
  -- mesmo pacote se enfileiram e não gastam a mesma sessão)
  SELECT cp.id, cp.status, cp.expires_at, cp.sessions_used, cp.total_sessions, sp.service_ids
    INTO _pac
    FROM public.client_packages cp
    JOIN public.service_packages sp ON sp.id = cp.package_id
   WHERE cp.id = _client_package_id AND cp.shop_id = _shop_id AND cp.client_id = _client_id
     FOR UPDATE OF cp;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INVALIDO');
  END IF;
  IF _pac.status = 'depleted' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  IF _pac.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INATIVO');
  END IF;
  IF _pac.expires_at IS NOT NULL AND _pac.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_VENCIDO');
  END IF;
  IF _pac.sessions_used >= _pac.total_sessions THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  -- pacote sem lista de serviços vale para todos (como listClientPackagesForService)
  IF coalesce(cardinality(_pac.service_ids), 0) > 0 AND NOT (_service_id = ANY (_pac.service_ids)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_NAO_COBRE');
  END IF;

  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do
  -- profissional), com preço 0: pago pelo pacote
  SELECT * INTO _res FROM public.book_appointment_admin(
    _shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 0,
    'Pago via pacote (sessão consumida)', _confirmar_google, _confirmar_expediente);
  IF _res.ok IS NOT TRUE OR _res.appointment_id IS NULL THEN
    -- nada foi gravado: a sessão do pacote não é consumida
    RETURN jsonb_build_object('ok', false, 'code', coalesce(_res.error, 'internal_error'));
  END IF;

  UPDATE public.client_packages
     SET sessions_used = sessions_used + 1,
         status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
   WHERE id = _client_package_id;
  _restantes := _pac.total_sessions - _pac.sessions_used - 1;

  -- a ligação atendimento -> pacote consumido (auditoria; também impede série
  -- de atendimento pago por pacote em brizu_criar_recorrencia)
  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  SELECT _res.appointment_id, _shop_id, 'pacote', a.status, a.status, _uid, 'equipe', NULL,
         jsonb_build_object('client_package_id', _client_package_id,
                            'sessions_used', _pac.sessions_used + 1,
                            'total_sessions', _pac.total_sessions)
    FROM public.appointments a WHERE a.id = _res.appointment_id;

  RETURN jsonb_build_object('ok', true, 'appointment_id', _res.appointment_id,
    'sessions_left', _restantes);
END;
$function$;

-- a vitrine volta à definição da 20261124003150 (antes das colunas, de que ela depende)
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE COALESCE(s.description, p.description)
        END AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '{}'::jsonb
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE ( SELECT (item.value ->> 'storage_path'::text)
                   FROM jsonb_array_elements(p.media) item(value)
                  WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
                 LIMIT 1)
        END AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.latitude, p.latitude)
        END AS latitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.longitude, p.longitude)
        END AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
    '[]'::jsonb AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos,
        CASE
            WHEN (s.city IS NOT NULL) THEN s.cidade_busca
            ELSE p.cidade_busca
        END AS cidade_busca,
    p.bairro_busca
   FROM ((public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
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
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos,
    s.cidade_busca,
    NULL::text AS bairro_busca
   FROM (public.shops s
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((s.marketplace_visible = true) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

CREATE OR REPLACE FUNCTION public.brizu_abrir_comanda_do_atendimento(_shop_id uuid, _appointment_id uuid)
    RETURNS TABLE(ok boolean, comanda_id uuid, situacao text, reason text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_comanda uuid;
  v_situacao text;
  v_servico text;
  v_preco integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  -- a trava do atendimento serializa dois cliques e a conclusão
  SELECT ap.* INTO a
    FROM public.appointments AS ap
   WHERE ap.id = _appointment_id AND ap.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT c.id, c.status INTO v_comanda, v_situacao
    FROM public.comandas AS c
   WHERE c.appointment_id = a.id AND c.status <> 'canceled';
  IF FOUND THEN
    RETURN QUERY SELECT true, v_comanda, CASE v_situacao WHEN 'closed' THEN 'ja_fechada' ELSE 'ja_aberta' END, NULL::text;
    RETURN;
  END IF;

  IF a.status IN ('canceled', 'no_show') THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_sem_cobranca'::text;
    RETURN;
  END IF;

  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, opened_by)
  VALUES (_shop_id, a.id, a.client_id, a.professional_id, auth.uid())
  RETURNING id INTO v_comanda;

  -- o preço combinado no agendamento, não o do catálogo. Preço zero (pacote, cortesia) não vira
  -- item: não há serviço a cobrar
  v_preco := round(a.price * 100)::integer;
  IF v_preco > 0 THEN
    SELECT s.name INTO v_servico FROM public.services AS s WHERE s.id = a.service_id;
    INSERT INTO public.comanda_items
      (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v_comanda, _shop_id, 'service', a.service_id, coalesce(v_servico, 'Serviço'), v_preco, 1, v_preco);
  END IF;

  RETURN QUERY SELECT true, v_comanda, 'nova'::text, NULL::text;
END;
$$;
DROP INDEX public.professional_services_com_preco_idx;

DROP FUNCTION public.list_public_booking_prices(uuid);
DROP FUNCTION public.brizu_confirmar_preco_do_atendimento(uuid, numeric);
DROP TRIGGER brizu_pacote_ja_pagou ON public.appointment_status_history;
DROP FUNCTION private.brizu_pacote_ja_pagou();
DROP TRIGGER brizu_preco_a_confirmar ON public.appointments;
DROP FUNCTION private.brizu_preco_a_confirmar();
DROP TRIGGER brizu_a_combinar_sem_valor ON public.services;
DROP TRIGGER brizu_a_combinar_sem_valor ON public.professional_services;
DROP FUNCTION private.brizu_a_combinar_sem_valor();

DELETE FROM public.appointment_status_history WHERE evento = 'preco';
ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
ALTER TABLE public.appointment_status_history
  ADD CONSTRAINT appointment_status_history_evento_check
  CHECK (evento IN ('status', 'checkin', 'horario', 'recorrencia', 'pacote', 'pacote_estorno',
                    'desfazer_chegada'));

ALTER TABLE public.appointments DROP COLUMN preco_a_confirmar;
ALTER TABLE public.services DROP COLUMN preco_tipo;
ALTER TABLE public.professional_services DROP COLUMN price, DROP COLUMN duration_minutes;

COMMIT;
