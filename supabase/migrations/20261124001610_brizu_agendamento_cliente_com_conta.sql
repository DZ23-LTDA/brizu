-- =============================================================================
-- Agendamento público de cliente que já tem conta no Brizu.
--
-- Defeito achado no teste em sandbox de 2026-11-28: a cliente agenda pela web
-- logada; link_clients_to_auth_user liga a ficha à conta (clients.auth_user_id).
-- No agendamento seguinte, book_appointment_guest só procurava ficha SEM conta,
-- tentava criar outra com o mesmo telefone, batia no índice único
-- clients_shop_id_phone_key e devolvia 'slot_taken': a cliente via "Esse horário
-- acabou de ser ocupado" com o horário livre e não agendava mais.
--
-- Agora:
--  - a rota web valida o token de login e passa o id da conta para
--    book_appointment_guest_com_reserva (_auth_user_id); a ficha com conta do
--    mesmo telefone só é usada se for DESSA conta (telefone ou e-mail não
--    autenticam ninguém), sem mudar nome nem e-mail;
--  - sem essa conta logada, devolve 'phone_linked_to_account' (a tela pede para
--    entrar na conta) em vez de criar agendamento em nome de outra pessoa;
--  - corrida de duas fichas novas com o mesmo telefone devolve 'client_conflict'
--    (tentar de novo), não 'slot_taken'.
-- O resto de book_appointment_guest é idêntico ao de 20261124000000 e o de
-- book_appointment_guest_com_reserva ao de 20261124001580. O WhatsApp chama
-- book_appointment_guest direto, sem conta: continua como cliente sem login.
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
  -- O WhatsApp (book_appointment_whatsapp) não marca conta: o telefone vem do
  -- conector e não há prova, no banco, de que é o do remetente da conversa.
  IF _client IS NULL THEN
    _conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;
    IF _conta_logada IS NOT NULL THEN
      SELECT c.id INTO _client
      FROM public.clients c
      WHERE c.shop_id = _shop_id
        AND c.phone = _guest_phone
        AND c.auth_user_id = _conta_logada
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

-- A assinatura muda (novo parâmetro): sai a de 10 argumentos, entra a de 11.
-- Código antigo que chama com 10 argumentos nomeados continua funcionando (o
-- novo tem padrão NULL), então a migração pode ir antes do código.
DROP FUNCTION IF EXISTS public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.book_appointment_guest_com_reserva(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _guest_name text,
  _guest_phone text,
  _guest_email text DEFAULT NULL,
  _notes text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL,
  _auth_user_id uuid DEFAULT NULL
)
RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  _r record;
  _repeticao boolean := false;
  _preco_centavos bigint;
  _valor bigint;
  _conta record;
BEGIN
  -- repetição: a chave já respondeu (nesta ou noutra transação) e vale ainda
  IF _idempotency_key IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.idempotency_keys i
       WHERE i.key = _idempotency_key AND i.expires_at > now()
    ) INTO _repeticao;
  END IF;

  -- conta logada (token validado pela rota web): só nesta transação, e limpa
  -- logo depois, para nenhuma outra chamada da mesma transação herdar
  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  SELECT b.ok, b.appointment_id, b.client_id, b.error INTO _r
    FROM public.book_appointment_guest(
      _shop_id, _professional_id, _service_id, _starts_at, _ends_at,
      _guest_name, _guest_phone, _guest_email, _notes, _idempotency_key
    ) AS b;
  PERFORM set_config('brizu.agendamento_conta', '', true);

  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
    SELECT t.policy_type, t.deposit_type, t.deposit_value INTO _conta
      FROM public.tenant_payment_accounts t
     WHERE t.shop_id = _shop_id
       AND t.policy_type IN ('FULL', 'DEPOSIT')
       AND t.stripe_status = 'ACTIVE'
       AND t.stripe_connected_account_id IS NOT NULL
       AND (t.card_enabled OR t.pix_enabled);

    IF FOUND THEN
      SELECT round(coalesce(a.price, 0) * 100) INTO _preco_centavos
        FROM public.appointments a WHERE a.id = _r.appointment_id;

      _valor := 0;
      IF _preco_centavos > 0 THEN
        IF _conta.policy_type = 'FULL' THEN
          _valor := _preco_centavos;
        ELSIF _conta.deposit_type IN ('PERCENTAGE', 'FIXED') AND _conta.deposit_value > 0 THEN
          _valor := CASE _conta.deposit_type
                      WHEN 'PERCENTAGE' THEN round(_preco_centavos * least(_conta.deposit_value, 100) / 100)
                      ELSE round(_conta.deposit_value * 100)
                    END;
          _valor := least(_valor, _preco_centavos);
        END IF;
      END IF;

      IF _valor >= 50 THEN
        UPDATE public.appointments a
           SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                             now() + interval '33 minutes')
         WHERE a.id = _r.appointment_id
           AND a.shop_id = _shop_id
           AND a.status = 'pending'
           AND a.created_at = now();   -- segunda guarda: criado nesta transação
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$fn$;

COMMENT ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid) IS
  'Agendamento público pela web: book_appointment_guest + reserva do horário (payment_hold_until) na mesma transação, quando a loja vai cobrar online. _auth_user_id = conta logada (token validado pela rota). Só service_role.';

REVOKE ALL ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid)
  TO service_role;

-- Permissões explícitas das três funções (CREATE OR REPLACE já as mantém; aqui
-- ficam escritas): a marca brizu.agendamento_conta só vale porque NENHUMA
-- delas é executável por anon ou authenticated.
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
