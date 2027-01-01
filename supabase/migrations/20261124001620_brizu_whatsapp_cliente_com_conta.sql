-- =============================================================================
-- Agendamento pelo WhatsApp de cliente que já tem conta (fecha a pendência da
-- 20261124001610).
--
-- Na 001610 o WhatsApp ficou de fora: o telefone chega do conector e, sozinho,
-- não prova que é o de quem conversa; a ficha com conta devolvia
-- phone_linked_to_account. A prova está no banco: whatsapp_conversations guarda
-- o número do remetente (gravado pelo webhook de entrada, src/lib/
-- whatsapp-inbound.server.ts) e as mensagens recebidas com o id do provedor.
-- book_appointment_whatsapp só marca
-- brizu.telefone_da_conversa quando a conversa informada é DESTA loja e o
-- telefone dela é o do pedido; sem isso, nada muda.
--
-- book_appointment_guest = corpo da 001610 + a marca; book_appointment_whatsapp
-- = corpo da 001450 + a conferência. Permissões: só service_role.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text) RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _validation record;
  _client uuid;
  _appointment uuid;
  _stored record;
  _request_hash text;
  _normalized_email text;
  _conta_logada uuid;
  _telefone_da_conversa boolean := false;
  _ficha_com_conta boolean := false;
  _restricao text;
BEGIN
  _guest_name := nullif(trim(coalesce(_guest_name, '')), '');
  _guest_phone := nullif(regexp_replace(coalesce(_guest_phone, ''), '[^0-9+]', '', 'g'), '');
  _normalized_email := nullif(lower(trim(coalesce(_guest_email, ''))), '');

  IF _guest_name IS NULL OR length(_guest_name) < 2 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_name_invalid'::text;
    RETURN;
  END IF;
  IF _guest_phone IS NULL OR length(_guest_phone) < 8 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _shop_id::text, _professional_id::text, _service_id::text,
        _starts_at::text, _ends_at::text, _guest_name, _guest_phone,
        coalesce(_normalized_email, ''), coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));

    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;

    IF FOUND AND _stored.expires_at > now() THEN
      IF _stored.scope <> 'public_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        nullif(_stored.response_body ->> 'client_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;

    IF FOUND THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    AND c.phone = _guest_phone
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at
  LIMIT 1
  FOR UPDATE;

  -- O telefone já é de uma ficha com conta (vinculada por link_clients_to_auth_user).
  -- Ela só é usada quando quem agenda ESTÁ LOGADO nessa conta: a rota web valida
  -- o token e book_appointment_guest_com_reserva põe o id da conta em
  -- brizu.agendamento_conta, só nesta transação. Saber o telefone (ou o e-mail)
  -- não basta para agendar em nome de uma conta. Nome e e-mail dela não mudam.
  -- WhatsApp (20261124001620): book_appointment_whatsapp marca
  -- brizu.telefone_da_conversa SÓ quando a conversa informada é desta loja e o
  -- telefone dela (gravado pelo webhook de entrada, número do remetente) é o do
  -- pedido; aí a ficha desse telefone é da pessoa que está conversando.
  IF _client IS NULL THEN
    _conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;
    _telefone_da_conversa := coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim';
    IF _conta_logada IS NOT NULL OR _telefone_da_conversa THEN
      SELECT c.id INTO _client
      FROM public.clients c
      WHERE c.shop_id = _shop_id
        AND (
          (_conta_logada IS NOT NULL AND c.phone = _guest_phone AND c.auth_user_id = _conta_logada)
          -- pela conversa: mesma forma canônica da prova (só dígitos, sem o 55)
          OR (_telefone_da_conversa
              AND regexp_replace(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', '')
                = regexp_replace(regexp_replace(coalesce(_guest_phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', ''))
        )
      ORDER BY c.created_at
      LIMIT 1
      FOR UPDATE;
    END IF;

    IF _client IS NOT NULL THEN
      _ficha_com_conta := true;
    ELSIF EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.shop_id = _shop_id AND c.phone = _guest_phone
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
  END IF;

  IF _client IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _guest_phone, _normalized_email, NULL, NULL)
    RETURNING id INTO _client;
  ELSIF NOT _ficha_com_conta AND _normalized_email IS NOT NULL THEN
    UPDATE public.clients
    SET email = coalesce(email, _normalized_email), updated_at = now()
    WHERE id = _client;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), '')
  ) RETURNING id INTO _appointment;

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'public_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'client_id', _client,
        'error', NULL,
        'request_hash', _request_hash
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, _client, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    -- duas primeiras reservas simultâneas com o mesmo telefone novo: a segunda
    -- bate no índice do telefone; isso não é horário ocupado, é tentar de novo
    GET STACKED DIAGNOSTICS _restricao = CONSTRAINT_NAME;
    IF _restricao = 'clients_shop_id_phone_key' THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.book_appointment_whatsapp(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _guest_name text,
  _guest_phone text,
  _conversation_id text,
  _guest_email text DEFAULT NULL::text,
  _notes text DEFAULT NULL::text,
  _idempotency_key text DEFAULT NULL::text,
  _correlation_id uuid DEFAULT NULL::uuid,
  _request_id uuid DEFAULT NULL::uuid
)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _r record;
  _ag record;
BEGIN
  IF _conversation_id IS NULL OR length(trim(_conversation_id)) = 0 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conversation_id_required'::text;
    RETURN;
  END IF;

  -- telefone comprovado pela conversa: ela é desta loja e o número do remetente
  -- (whatsapp_conversations.phone, do webhook de entrada) é o do pedido. Compara
  -- só dígitos, sem o 55 do país. Marca só nesta chamada; limpa logo depois.
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_conversations w
     WHERE w.id::text = trim(_conversation_id)
       AND w.shop_id = _shop_id
       AND regexp_replace(regexp_replace(coalesce(w.phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', '')
           = regexp_replace(regexp_replace(coalesce(_guest_phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', '')
       AND length(regexp_replace(coalesce(_guest_phone, ''), '[^0-9]', '', 'g')) >= 10
       -- e o remetente escreveu de fato: mensagem recebida com id do provedor
       -- (o webhook exige external_id; telas internas não o gravam)
       AND EXISTS (
         SELECT 1 FROM public.whatsapp_messages m
          WHERE m.conversation_id = w.id
            AND m.direction = 'inbound'
            AND m.external_id IS NOT NULL
       )
  ) THEN
    PERFORM set_config('brizu.telefone_da_conversa', 'sim', true);
  END IF;

  SELECT * INTO _r
  -- parâmetros nomeados: uma troca de ordem nunca grava um valor no campo errado
  FROM public.book_appointment_guest(
    _shop_id => _shop_id,
    _professional_id => _professional_id,
    _service_id => _service_id,
    _starts_at => _starts_at,
    _ends_at => _ends_at,
    _guest_name => _guest_name,
    _guest_phone => _guest_phone,
    _guest_email => _guest_email,
    _notes => _notes,
    _idempotency_key => _idempotency_key
  );
  PERFORM set_config('brizu.telefone_da_conversa', '', true);

  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
    -- dados da própria reserva gravada (numa repetição, a original)
    SELECT a.shop_id, a.professional_id, a.service_id, a.starts_at, a.ends_at
      INTO _ag
      FROM public.appointments a
     WHERE a.id = _r.appointment_id
       AND a.shop_id = _shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'whatsapp_booking_marker_without_appointment'
        USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.domain_events (
      tenant_id, aggregate_type, aggregate_id, event_type, source,
      correlation_id, request_id, idempotency_key, payload
    ) VALUES (
      _shop_id,
      'appointment',
      _r.appointment_id,
      'WHATSAPP_BOOKING_CREATED'::public.domain_event_type,
      'whatsapp',
      _correlation_id,
      _request_id,
      _idempotency_key,
      jsonb_build_object(
        'appointment_id', _r.appointment_id,
        'shop_id', _ag.shop_id,
        'professional_id', _ag.professional_id,
        'service_id', _ag.service_id,
        'starts_at', _ag.starts_at,
        'ends_at', _ag.ends_at,
        -- forma canônica (a mesma que a checagem durável procura)
        'conversation_id', trim(_conversation_id)
      )
    )
    ON CONFLICT (aggregate_id, event_type)
      WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type
      DO NOTHING;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$function$;

REVOKE ALL ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) TO service_role;
REVOKE ALL ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) TO service_role;
