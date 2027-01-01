-- =============================================================================
-- Chave de idempotência da reserva só devolve resposta gravada com a reserva
-- VIVA (defeito achado na correção 11, emissão única do WhatsApp).
--
-- Antes: book_appointment_guest devolvia a resposta gravada da chave (validade
-- de 1 dia) qualquer que fosse o destino da reserva. No WhatsApp, a chave é o
-- pedido (conversa, data, hora, serviço, profissional) e a checagem inicial do
-- app (check_idempotency) lê idempotency_records, que o WhatsApp nunca grava:
-- reservar, cancelar e pedir de novo o mesmo horário recebia a reserva
-- CANCELADA como "ok" e o cliente ouvia "Agendamento confirmado" sem reserva
-- nenhuma; com a reserva apagada, book_appointment_whatsapp levantava
-- whatsapp_booking_marker_without_appointment e o pedido virava "tente de
-- novo" até a chave vencer.
--
-- Agora (mesma trava da chave, mesma transação):
--   - mesma chave, outro pedido: idempotency_key_reused (como antes);
--   - mesma chave, mesmo pedido, reserva existente nesta loja e ativa: a
--     resposta gravada (reentrega = a mesma reserva, nada novo — a emissão única
--     da reentrega não muda);
--   - reserva DESTA loja cancelada, com falta ou apagada: a chave sai e o
--     pedido segue como reserva nova, que grava a chave de novo (aponta para
--     a nova). A chave é global: a de OUTRA loja nunca é apagada nem
--     reaproveitada, nem depois de vencida (hash diferente ou loja sem prova
--     = idempotency_key_reused; as chaves antigas recebem o shop_id da reserva
--     que referenciam); a
--     chave passa a gravar o shop_id da reserva, para a apagada ser
--     reconhecida como desta loja.
-- A conferência da reserva viva vem ANTES do hash: "qualquer profissional" no
-- WhatsApp usa a mesma chave para todos os candidatos, e a recompra depois do
-- cancelamento pode cair noutro profissional (hash diferente).
-- book_appointment_guest_com_reserva (web) passa a reconhecer a repetição por
-- um sinal explícito da função interna (brizu.reserva_criada, ligado só no
-- INSERT, local à transação), e não mais pela existência da chave: a reserva
-- nova de uma chave rebindada recebe a retenção de pagamento, e a repetição na
-- mesma transação não a recebe de novo.
--
-- Corpos = os vigentes (book_appointment_guest da 20261124001620,
-- book_appointment_guest_com_reserva da 20261124001610) + estas mudanças.
-- Permissões: só service_role (reafirmadas no fim).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
  _gravada uuid;
  -- NULL = não se aplica (sem chave, vencida, outro escopo, resposta de erro
  -- ou reserva de outra loja)
  _viva boolean;
  _da_loja boolean;
  _achou boolean := false;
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
    -- guardado: a leitura da reserva abaixo muda FOUND
    _achou := FOUND;

    -- 20261124001760: a chave de uma reserva DESTA loja que foi ENCERRADA
    -- (cancelada, com falta) ou APAGADA não segura mais nada — conferido ANTES
    -- do hash: no WhatsApp, "qualquer profissional" usa a mesma chave para todos
    -- os candidatos e o hash leva o profissional resolvido; a recompra depois do
    -- cancelamento pode cair noutro profissional e não pode virar
    -- idempotency_key_reused. A chave é GLOBAL (sem loja): chave de OUTRA loja
    -- nunca é apagada nem reaproveitada (_viva NULL -> a regra de sempre: hash
    -- diferente = idempotency_key_reused). Só chaves de reserva (escopo
    -- public_booking) com resposta de sucesso.
    --   true  = reserva desta loja, fora de canceled/no_show;
    --   false = reserva desta loja encerrada, ou apagada e comprovadamente
    --           desta loja (shop_id gravado na chave a partir desta migração;
    --           nas chaves antigas, só se o pedido for o mesmo: o hash leva a loja);
    --   NULL  = de outra loja, ou apagada sem prova de ser desta.
    IF _achou AND _stored.expires_at > now() AND _stored.scope = 'public_booking'
       AND coalesce((_stored.response_body ->> 'ok')::boolean, false) THEN
      _gravada := nullif(_stored.response_body ->> 'appointment_id', '')::uuid;
      SELECT a.shop_id = _shop_id, a.status NOT IN ('canceled', 'no_show')
        INTO _da_loja, _viva
        FROM public.appointments a
       WHERE a.id = _gravada
         -- trava a reserva até o fim desta transação: um cancelamento
         -- concorrente espera, e a decisão "viva" não fica velha antes da resposta
         FOR SHARE;
      IF _da_loja IS NULL THEN
        -- reserva apagada (a leitura acima não achou linha)
        _viva := CASE
          WHEN _stored.response_body ->> 'shop_id' = _shop_id::text THEN false
          WHEN _stored.response_body ->> 'shop_id' IS NULL
               AND _stored.response_body ->> 'request_hash' = _request_hash THEN false
          ELSE NULL
        END;
      ELSIF NOT _da_loja THEN
        _viva := NULL;
      END IF;
    END IF;

    IF _achou AND _stored.expires_at > now() AND _viva IS DISTINCT FROM false THEN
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

    -- chave VENCIDA sem prova de ser desta loja: não é apagada nem
    -- reaproveitada (a chave é global; o contrato vale mesmo depois do
    -- vencimento). Prova = shop_id registrado igual a esta loja, ou, nas chaves
    -- de reserva (public_booking) sem shop_id, as antigas, o MESMO pedido (o hash leva a
    -- loja). O preenchimento no fim desta migração grava o shop_id das chaves
    -- antigas cuja reserva ainda existe.
    IF _achou AND _stored.expires_at <= now()
       AND NOT (
         coalesce(_stored.scope = 'public_booking'
                  AND _stored.response_body ->> 'shop_id' = _shop_id::text, false)
         OR coalesce(_stored.scope = 'public_booking'
                     AND _stored.response_body ->> 'shop_id' IS NULL
             AND _stored.response_body ->> 'request_hash' = _request_hash, false)
       ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
      RETURN;
    END IF;

    -- chave vencida (desta loja, ou antiga sem loja registrada), ou de reserva
    -- encerrada/apagada desta loja: sai (sob a trava da chave e o FOR UPDATE)
    -- e a reserva nova grava a chave de novo no fim
    IF _achou THEN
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
  -- 20261124001760: sinal explícito de "reserva criada NESTA chamada" para quem
  -- envolve esta função (book_appointment_guest_com_reserva), só nesta
  -- transação; desfeito junto se o bloco abaixo cair na exceção
  PERFORM set_config('brizu.reserva_criada', _appointment::text, true);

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
        'request_hash', _request_hash,
        -- 20261124001760: a loja da reserva (a chave é global)
        'shop_id', _shop_id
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
$function$;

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
  -- sinal de "reserva criada nesta chamada" (book_appointment_guest o liga só
  -- no INSERT): limpo antes, para nada de uma chamada anterior valer aqui
  PERFORM set_config('brizu.reserva_criada', '', true);
  -- conta logada (token validado pela rota web): só nesta transação, e limpa
  -- logo depois, para nenhuma outra chamada da mesma transação herdar
  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  SELECT b.ok, b.appointment_id, b.client_id, b.error INTO _r
    FROM public.book_appointment_guest(
      _shop_id, _professional_id, _service_id, _starts_at, _ends_at,
      _guest_name, _guest_phone, _guest_email, _notes, _idempotency_key
    ) AS b;
  PERFORM set_config('brizu.agendamento_conta', '', true);

  -- repetição = a reserva devolvida NÃO foi criada nesta chamada (resposta
  -- gravada de uma reserva viva), pelo sinal explícito da função interna — nem
  -- pela existência da chave (com a 001760 a chave de uma reserva encerrada é
  -- rebindada para uma reserva NOVA, que tem de receber a retenção) nem por
  -- created_at = now() (igual para tudo criado na mesma transação)
  _repeticao := _r.appointment_id IS NULL
    OR coalesce(current_setting('brizu.reserva_criada', true), '') IS DISTINCT FROM _r.appointment_id::text;
  PERFORM set_config('brizu.reserva_criada', '', true);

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
           AND a.status = 'pending';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$fn$;

COMMENT ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid) IS
  'Agendamento público pela web: book_appointment_guest + reserva do horário (payment_hold_until) na mesma transação, quando a loja vai cobrar online. _auth_user_id = conta logada (token validado pela rota). Só service_role.';

-- Chaves de reserva gravadas antes desta migração: o shop_id da reserva que
-- elas referenciam (quando ela ainda existe), para a regra acima reconhecer a
-- loja dona também nelas. As de reserva já apagada ficam sem shop_id e só o
-- MESMO pedido (hash com a loja) as reaproveita.
UPDATE public.idempotency_keys i
   SET response_body = i.response_body || jsonb_build_object('shop_id', a.shop_id)
  FROM public.appointments a
 WHERE i.scope = 'public_booking'
   AND i.response_body ->> 'shop_id' IS NULL
   -- conversão só de uuid bem formado (um valor inválido não derruba a migração)
   AND a.id = CASE
         WHEN i.response_body ->> 'appointment_id'
              ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (i.response_body ->> 'appointment_id')::uuid
       END;

REVOKE ALL ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) TO service_role;
REVOKE ALL ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid)
  TO service_role;
