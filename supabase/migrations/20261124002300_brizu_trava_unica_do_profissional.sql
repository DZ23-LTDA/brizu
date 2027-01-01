-- F26, etapa 2 (achado A2): UMA chave de trava consultiva por profissional em
-- todos os caminhos que criam, remarcam ou reservam horário.
--
-- Antes havia duas chaves: 'booking-professional:'||prof (agendamento público,
-- WhatsApp, cliente logado, Google, feriados) e prof::text (painel, pacote,
-- recorrência, mover, remarcar, Sofia, reserva de horário). Público e painel
-- não se serializavam: quem segurava a sobreposição era só o EXCLUDE
-- appointments_no_overlap, e o perdedor caía no erro da constraint em vez de
-- esperar e receber a recusa tratada. O Google e os feriados pegavam as duas.
--
-- Agora todos usam private.trava_profissional(prof), com a chave do público
-- ('booking-professional:'||prof). Só book_appointment_guest NÃO é recriada
-- aqui: já usa essa chave escrita direto (e a 20261124002250 a altera); a
-- expressão é a MESMA, então ela se serializa com as demais. A remarcação pelo
-- cliente (reschedule_appointment_authorized) entra aqui também: deixada na
-- chave antiga, ela deixava de se serializar com o Google e os feriados, que
-- antes pegavam as duas chaves (CI 48441206771). Só a linha da
-- trava muda em cada função; o resto é a definição vigente, copiada da última
-- migração que a criou. A prova está em tests/sql/agenda-caminhos-concorrencia.sh
-- (público x painel: B espera a trava consultiva de A, não o EXCLUDE) e em
-- tests/sql/trava-unica-do-profissional.sql.
--
-- AMARRAÇÃO DE DEPLOY: esta migração só vai para produção JUNTO com a
-- 20261124002310, que põe a trava do profissional ANTES do FOR UPDATE da linha
-- no mover e na remarcação pelo cliente (com a chave única, a ordem invertida
-- permite deadlock com a remarcação da Sofia; o Postgres o derruba com 40P01).
BEGIN;

CREATE OR REPLACE FUNCTION private.trava_profissional(_prof uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $trava$
BEGIN
  -- a mesma chave que book_appointment_guest escreve direto
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('booking-professional:' || _prof::text, 0)
  );
END
$trava$;

COMMENT ON FUNCTION private.trava_profissional(uuid) IS
  'F26 (A2): trava consultiva única por profissional; toda criação, remarcação ou reserva de horário passa por ela (ou pela mesma chave escrita direto).';

-- só o dono das funções da agenda (SECURITY DEFINER) a chama
REVOKE ALL ON FUNCTION private.trava_profissional(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- book_appointment_admin
CREATE OR REPLACE FUNCTION public.book_appointment_admin(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE _id uuid;
BEGIN
 
-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client_id AND shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;

-- book_appointment_safe
CREATE OR REPLACE FUNCTION public.book_appointment_safe(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _id UUID;
  _auth_user_id UUID;
BEGIN
  _auth_user_id := auth.uid();
  IF _auth_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text; RETURN;
  END IF;

  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND marketplace_visible = true AND plan_status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;

  IF _client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clients
    WHERE id = _client_id AND shop_id = _shop_id
      AND (auth_user_id = _auth_user_id OR user_id = _auth_user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text; RETURN;
  END IF;

  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _auth_user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _auth_user_id
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;

-- book_appointment_customer
CREATE OR REPLACE FUNCTION public.book_appointment_customer(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _user_id uuid := auth.uid();
  _validation record;
  _appointment uuid;
  _stored record;
  _request_hash text;
BEGIN
  IF _user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = _client_id
      AND c.shop_id = _shop_id
      AND (c.auth_user_id = _user_id OR c.user_id = _user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _user_id::text, _shop_id::text, _professional_id::text,
        _service_id::text, _client_id::text, _starts_at::text, _ends_at::text,
        coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('customer_booking:' || _idempotency_key, 0));
    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;
    IF FOUND AND _stored.expires_at > now() THEN
      IF _stored.scope <> 'customer_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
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
    RETURN QUERY SELECT false, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client_id,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), '')
  ) RETURNING id INTO _appointment;

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'customer_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'error', NULL,
        'request_hash', _request_hash
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
END;
$$;

-- brizu_mover_atendimento
CREATE OR REPLACE FUNCTION public.brizu_mover_atendimento(
  _appointment_id uuid,
  _professional_id uuid,
  _starts_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _ends timestamptz;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _appointment_id IS NULL OR _professional_id IS NULL OR _starts_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava (quem não tem acesso não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _apt.status::text);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  IF _starts_at = _apt.starts_at AND _professional_id = _apt.professional_id THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true,
      'starts_at', _apt.starts_at, 'ends_at', _apt.ends_at, 'professional_id', _apt.professional_id);
  END IF;
  -- como book_appointment_admin: não agenda no passado
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DATA_INVALIDA');
  END IF;

  -- choque de horário: a MESMA trava consultiva do profissional que
  -- book_appointment_admin usa (reservas e movimentos se enfileiram)
  PERFORM private.trava_profissional(_professional_id);
  IF EXISTS (
    SELECT 1 FROM public.appointments o
     WHERE o.professional_id = _professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
     WHERE b.shop_id = _shop AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO');
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, professional_id = _professional_id
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'horario', _apt.status, _apt.status, _uid, 'equipe', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at,
                                'professional_id', _apt.professional_id),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends,
                                  'professional_id', _professional_id)));

  RETURN jsonb_build_object('ok', true, 'idempotente', false,
    'starts_at', _starts_at, 'ends_at', _ends, 'professional_id', _professional_id);
END;
$$;

-- reschedule_appointment
CREATE OR REPLACE FUNCTION public.reschedule_appointment(_appointment_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _prof uuid;
  _shop uuid;
  _client uuid;
  _uid uuid := auth.uid();
BEGIN
  SELECT professional_id, shop_id, client_id
    INTO _prof, _shop, _client
    FROM public.appointments WHERE id = _appointment_id;
  IF _prof IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  -- coalesce porque auth.role()/auth.uid() são NULL sem claims JWT e comparação
  -- com NULL nunca é TRUE.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;                                        -- backend confiável
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;                                        -- dono ou membro da loja
  ELSIF _uid IS NOT NULL AND _client IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients c
       WHERE c.id = _client
         AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
    NULL;                                        -- o próprio cliente
  ELSE
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_prof);

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _prof
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _prof AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET starts_at = _starts_at, ends_at = _ends_at, updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

-- reschedule_appointment_authorized
CREATE OR REPLACE FUNCTION public.reschedule_appointment_authorized(
  _appointment_id uuid,
  _starts_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _ends timestamptz;
  _p record;
  _horas numeric;
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
  _no_expediente boolean := false;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- nulo ou valor especial (infinity/-infinity) não é horário de agenda
  IF _appointment_id IS NULL OR _starts_at IS NULL OR NOT isfinite(_starts_at) THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- autoriza sem trava (quem não é o cliente não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop
    FROM public.appointments AS a
    JOIN public.clients AS c ON c.id = a.client_id
   WHERE a.id = _appointment_id
     AND (c.user_id = _uid OR c.auth_user_id = _uid);
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- loja/plano somente leitura: nem o cliente grava (como a gerência)
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.status, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop OR NOT EXISTS (
    SELECT 1 FROM public.clients AS c
     WHERE c.id = _apt.client_id AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;
  -- só agendamento em aberto E ainda por acontecer (um atendimento que já
  -- passou não é "ressuscitado" para o futuro)
  IF _apt.status NOT IN ('pending', 'confirmed') OR _apt.starts_at <= now() THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;

  -- a duração é a do agendamento (não vem da tela); agendamento gravado com
  -- duração zero ou negativa (dado torto) não é remarcado
  IF _apt.ends_at IS NULL OR _apt.ends_at <= _apt.starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  -- sem tolerância: o novo início tem de estar no futuro (o horário atual
  -- passa: o status acima já garante que ele é futuro)
  IF _starts_at <= now() THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- expediente da loja (20261124002030): a MESMA regra do motor de
  -- disponibilidade; o cliente não remarca para fora dele
  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _apt.shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- o dia local do início e o anterior (expediente que passa da meia-noite)
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _apt.shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL;   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
    CONTINUE WHEN NOT FOUND;
    -- horário de parede que não existe no fuso (salto do horário de verão):
    -- o dia não vale, como no motor (zonedLocalEpoch devolve null). Hoje o
    -- fuso é único e sem horário de verão (shops_timezone_unico_chk); a regra
    -- fica igual dos dois lados mesmo assim (auditoria 002030, rodada 1)
    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                     (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                     (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                     ((_dia + 1)::timestamp)) AS t(parede)
       WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
    );
    _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
    _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
    IF _fecha <= _abre THEN
      _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
    END IF;
    CONTINUE WHEN _starts_at < _abre OR _ends > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends, '[)');
    END IF;
    _no_expediente := true;
    EXIT;
  END LOOP;
  IF NOT _no_expediente THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- mesmo horário: nada muda (DEPOIS do expediente: a regra vale para todo
  -- horário que o cliente manda, auditoria 002030, rodada 1)
  IF _starts_at = _apt.starts_at THEN
    RETURN QUERY SELECT true, NULL::text; RETURN;
  END IF;

  -- prazo da política: dentro da janela gratuita antes do horário ATUAL, não
  -- remarca (a remarcação não pode fugir da taxa de cancelamento)
  -- (FOUND, não "_p IS NOT NULL": um registro com qualquer coluna nula daria
  -- falso e pularia o prazo)
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;
  SELECT * INTO _p FROM public.barber_cancellation_policies WHERE shop_id = _apt.shop_id LIMIT 1;
  IF FOUND AND coalesce(_p.enabled, false)
     AND _horas < coalesce(_p.free_window_hours, 0) THEN
    RETURN QUERY SELECT false, 'reschedule_window_closed'::text; RETURN;
  END IF;

  -- choque de horário: a mesma trava consultiva do profissional da gerência e
  -- das reservas (movimentos e reservas se enfileiram)
  PERFORM private.trava_profissional(_apt.professional_id);
  IF EXISTS (
    SELECT 1 FROM public.appointments AS o
     WHERE o.professional_id = _apt.professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- horário segurado por uma reserva em andamento de OUTRA pessoa (hold_slot,
  -- sob a mesma trava do profissional): não toma
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _apt.professional_id
       AND h.expires_at > now()
       AND h.held_by IS DISTINCT FROM _uid
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- agenda externa do profissional (Google): o motor da lista conta como
  -- ocupado, o banco também (como book_appointment_safe, 20261124001610;
  -- auditoria 002030, rodada 3)
  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks AS g
     WHERE g.professional_id = _apt.professional_id
       AND g.start_time < _ends AND g.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _apt.shop_id
       AND (b.professional_id IS NULL OR b.professional_id = _apt.professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, updated_at = now()
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _apt.shop_id, 'horario', _apt.status, _apt.status, _uid, 'cliente', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends)));

  RETURN QUERY SELECT true, NULL::text;
END;
$$;

-- reschedule_appointment_safe
CREATE OR REPLACE FUNCTION public.reschedule_appointment_safe(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _shop uuid;
  _cur_prof uuid;
  _is_service_role boolean := (current_setting('request.jwt.claims', true)::jsonb->>'role') = 'service_role';
BEGIN
  SELECT shop_id, professional_id INTO _shop, _cur_prof
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop AND COALESCE(active, true) = true
  ) THEN
    RETURN QUERY SELECT false, 'professional_invalid'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _professional_id
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET professional_id = _professional_id,
         starts_at = _starts_at,
         ends_at   = _ends_at,
         updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

-- hold_slot
CREATE OR REPLACE FUNCTION public.hold_slot(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _ttl_seconds integer DEFAULT 90) RETURNS TABLE(ok boolean, hold_id uuid, expires_at timestamp with time zone, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  _uid UUID := auth.uid();
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
  _active INTEGER;
  MAX_ACTIVE_HOLDS CONSTANT INTEGER := 3;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'not_authenticated'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  -- O profissional tem de ser desta loja, e estar ativo. Sem isto, a trava
  -- bloqueia a agenda de um tenant e fica contabilizada em outro.
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id
       AND p.shop_id = _shop_id
       AND p.active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_professional'; RETURN;
  END IF;

  -- E a loja tem de estar aberta a agendamento. Membro da loja segue podendo
  -- travar horario mesmo com a agenda publica fechada (uso interno de balcao).
  IF NOT public.shop_is_bookable(_shop_id)
     AND NOT public.is_shop_member(_shop_id, _uid) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'bookings_closed'; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  -- Teto por usuario, contando so o que ainda esta em pe e nao sera substituido
  -- pela propria chamada (o DELETE mais abaixo libera as travas sobrepostas).
  SELECT count(*) INTO _active
    FROM public.appointment_holds h
   WHERE h.held_by = _uid
     AND h.expires_at > now()
     AND NOT (h.professional_id = _professional_id
              AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)'));

  IF _active >= MAX_ACTIVE_HOLDS AND NOT public.is_shop_member(_shop_id, _uid) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'too_many_holds'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_taken'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _uid
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_held'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'blocked'; RETURN;
  END IF;

  _exp := now() + make_interval(secs => _ttl);

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _uid
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, _client_id, _uid, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $$;

-- hold_slot_guest
CREATE OR REPLACE FUNCTION public.hold_slot_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _visitor_key uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _ttl_seconds integer DEFAULT 90) RETURNS TABLE(ok boolean, hold_id uuid, expires_at timestamp with time zone, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
  _active INTEGER;
  MAX_ACTIVE_HOLDS CONSTANT INTEGER := 3;
BEGIN
  -- So o backend. O visitante nunca fala com esta funcao diretamente.
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: hold_slot_guest e exclusiva do backend'
      USING ERRCODE = '42501';
  END IF;

  IF _visitor_key IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'visitor_key_required'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_professional'; RETURN;
  END IF;

  -- Visitante nunca e membro: agenda publica fechada significa fechada.
  IF NOT public.shop_is_bookable(_shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'bookings_closed'; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  SELECT count(*) INTO _active
    FROM public.appointment_holds h
   WHERE h.held_by = _visitor_key
     AND h.expires_at > now()
     AND NOT (h.professional_id = _professional_id
              AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)'));

  IF _active >= MAX_ACTIVE_HOLDS THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'too_many_holds'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_taken'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
     WHERE h.professional_id = _professional_id
       AND h.expires_at > now()
       AND h.held_by <> _visitor_key
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_held'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE shop_id = _shop_id
       AND (professional_id IS NULL OR professional_id = _professional_id)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'blocked'; RETURN;
  END IF;

  _exp := now() + make_interval(secs => _ttl);

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _visitor_key
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, NULL, _visitor_key, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $$;

-- brizu_aplicar_bloqueio_google
CREATE OR REPLACE FUNCTION public.brizu_aplicar_bloqueio_google(
  _professional_id uuid,
  _trava uuid,
  _id uuid,
  _shop_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _title text,
  _reason text,
  _existente boolean
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  -- as travas do profissional ANTES de gravar (e antes da conferência da trava
  -- de releitura, que trava a linha do token): reservas e remarcações em curso
  -- terminam primeiro, e as que chegarem esperam este bloqueio
  PERFORM private.trava_profissional(_professional_id);
  PERFORM private.brizu_conferir_trava_releitura_google(_professional_id, _trava);
  IF _reason IS NULL OR left(_reason, 5) <> 'gcal:' THEN
    RAISE EXCEPTION 'calendar_bloqueio_invalido' USING ERRCODE = 'P0001';
  END IF;
  IF _existente THEN
    UPDATE public.barber_schedule_blocks
       SET starts_at = _starts_at,
           ends_at = _ends_at,
           title = _title
     WHERE id = _id
       AND shop_id = _shop_id
       AND professional_id = _professional_id
       AND reason = _reason
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.barber_schedule_blocks (id, shop_id, professional_id, starts_at, ends_at, title, reason)
    VALUES (_id, _shop_id, _professional_id, _starts_at, _ends_at, _title, _reason)
    ON CONFLICT (id) DO UPDATE
       SET starts_at = EXCLUDED.starts_at,
           ends_at = EXCLUDED.ends_at,
           title = EXCLUDED.title
     WHERE barber_schedule_blocks.shop_id = EXCLUDED.shop_id
       AND barber_schedule_blocks.professional_id = EXCLUDED.professional_id
       AND barber_schedule_blocks.reason = EXCLUDED.reason
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$fn$;

-- brizu_definir_feriados_fechados
CREATE OR REPLACE FUNCTION public.brizu_definir_feriados_fechados(
  _shop_id uuid,
  _fechado boolean,
  _itens jsonb
) RETURNS integer
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _n integer := 0;
  _item jsonb;
  _tz text;
  _hoje date;
  _dia date;
  _prof uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _fechado IS NULL OR jsonb_typeof(_itens) IS DISTINCT FROM 'array'
     OR jsonb_array_length(_itens) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END IF;

  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops s WHERE s.id = _shop_id;
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END IF;
  BEGIN
    _hoje := (now() AT TIME ZONE _tz)::date; -- fuso inválido cai aqui (pg_timezone_names é lento)
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END;

  FOR _item IN SELECT value FROM jsonb_array_elements(_itens) LOOP
    IF coalesce(_item->>'reason', '') !~ '^feriado_nacional:\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END IF;
    BEGIN
      _dia := substr(_item->>'reason', length('feriado_nacional:') + 1)::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END;
    IF _dia < _hoje
       OR extract(year FROM _dia) NOT IN (extract(year FROM _hoje), extract(year FROM _hoje) + 1)
       OR _dia NOT IN (SELECT public.brizu_feriados_nacionais(extract(year FROM _dia)::int)) THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END IF;
    IF _fechado THEN
      IF (_item->>'starts_at')::timestamptz IS DISTINCT FROM (_dia::timestamp AT TIME ZONE _tz)
         OR (_item->>'ends_at')::timestamptz IS DISTINCT FROM ((_dia + 1)::timestamp AT TIME ZONE _tz)
         OR length(coalesce(_item->>'title', '')) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_feriados:' || _shop_id::text, 0));

  IF _fechado THEN
    -- Mesma ordem sempre (por id) e as duas chaves usadas pelas reservas. Todos os
    -- profissionais da loja (ativos ou não); profissional novo espera esta trava
    -- da loja (gatilho trg_brizu_profissional_espera_feriados abaixo).
    FOR _prof IN
      SELECT p.id FROM public.professionals p WHERE p.shop_id = _shop_id ORDER BY p.id
    LOOP
      -- a mesma chave de private.trava_profissional (esta função é SECURITY INVOKER)
    PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _prof::text, 0));
    END LOOP;

    INSERT INTO public.barber_schedule_blocks
      (shop_id, professional_id, starts_at, ends_at, title, reason)
    SELECT _shop_id, NULL, (i->>'starts_at')::timestamptz, (i->>'ends_at')::timestamptz,
           i->>'title', i->>'reason'
      FROM jsonb_array_elements(_itens) AS i
    ON CONFLICT (shop_id, reason)
      WHERE professional_id IS NULL AND reason LIKE 'feriado\_nacional:%'
      DO NOTHING;
    GET DIAGNOSTICS _n = ROW_COUNT;
  ELSE
    DELETE FROM public.barber_schedule_blocks
     WHERE shop_id = _shop_id
       AND professional_id IS NULL
       AND reason IN (SELECT i->>'reason' FROM jsonb_array_elements(_itens) AS i);
    GET DIAGNOSTICS _n = ROW_COUNT;
  END IF;
  RETURN _n;
END;
$$;

COMMIT;
