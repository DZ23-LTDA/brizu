-- ROLLBACK da 20261124002390 (F23 passo 1, forma canônica do telefone da ficha).
-- GERADO junto com a migração (scratchpad f23-gerar.py); ensaiado no banco local
-- (ida, volta e ida de novo) antes do commit.
--
-- ORDEM NO DEPLOY: primeiro volte o APP para o commit anterior (o app desta
-- migração consulta clients.telefone_em_conciliacao); depois rode este arquivo
-- como postgres:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <este arquivo>
--
-- O que volta: o telefone de cada ficha normalizada (só onde ele não mudou
-- depois do deploy), o único por texto (shop_id, phone), book_appointment_guest
-- (versão da 20261124002330) e book_appointment_whatsapp (da 20261124001620),
-- o privilégio da função canônica. Sai: os gatilhos, a coluna e a tabela de
-- conciliação, as funções novas e a cópia dos telefones antigos.
-- O que NÃO volta: upsert_public_booking_client, link_clients_to_auth_user,
-- link_current_auth_user_clients e link_my_client_records (sem chamador; ligavam
-- ficha à conta sem prova). Se o único por texto não puder voltar (duas fichas
-- criadas depois do deploy com o mesmo texto), a transação inteira falha e nada
-- muda: concilie as duas antes.
BEGIN;
-- trava a tabela de fichas de uma vez, no modo mais forte que este arquivo usa
-- (sem subir de trava no meio: sem impasse com o app); sem trava em 15 s, falha
-- inteiro e é só rodar de novo
SET LOCAL lock_timeout = '15s';
LOCK TABLE public.clients IN ACCESS EXCLUSIVE MODE;

DROP TRIGGER IF EXISTS a01_brizu_ficha_fone_canonico ON public.clients;
DROP TRIGGER IF EXISTS a00_brizu_ficha_conciliacao_so_servidor ON public.clients;

DO $$
DECLARE v_voltaram int := 0;
BEGIN
  IF to_regclass('private.brizu_f23_telefone_antes') IS NOT NULL THEN
    ALTER TABLE public.clients DISABLE TRIGGER USER;
    BEGIN
      UPDATE public.clients c
         SET phone = a.phone_antes
        FROM private.brizu_f23_telefone_antes a
       WHERE a.client_id = c.id
         AND c.phone = private.brizu_cadastro_fone_nacional(a.phone_antes);
      GET DIAGNOSTICS v_voltaram = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      ALTER TABLE public.clients ENABLE TRIGGER USER;
      RAISE;
    END;
    ALTER TABLE public.clients ENABLE TRIGGER USER;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.clients'::regclass
                AND NOT t.tgisinternal AND t.tgenabled <> 'O') THEN
    RAISE EXCEPTION 'F23 rollback: gatilho de public.clients ficou desligado';
  END IF;
  RAISE NOTICE 'F23 rollback: % ficha(s) com o telefone de antes', v_voltaram;
END;
$$;

DROP INDEX IF EXISTS public.clients_shop_fone_nacional_uniq;
DROP INDEX IF EXISTS public.clients_shop_phone_idx;
ALTER TABLE public.clients ADD CONSTRAINT clients_shop_id_phone_key UNIQUE (shop_id, phone);

-- book_appointment_guest: a versão da 20261124002330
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
  _agendado_por uuid;
  _telefone_da_conversa boolean := false;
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
  -- 20261124002330: a conta logada (validada pela rota web, marcada por
  -- book_appointment_guest_com_reserva só nesta transação) é lida logo no
  -- início: vira agendado_por do agendamento, também quando a ficha já existia
  _conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;
  -- agendado_por só com conta que existe e não foi apagada. Quem garante que a
  -- conta é a de quem chama é a rota web (valida o Bearer com auth.getUser antes
  -- de book_appointment_guest_com_reserva, que só service_role executa); aqui o
  -- banco recusa ao menos id inexistente ou de conta apagada (achado MÉDIO do
  -- Codex, rodada 1)
  SELECT u.id INTO _agendado_por
    FROM auth.users AS u
   WHERE u.id = _conta_logada
     AND u.deleted_at IS NULL;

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

    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.shop_id = _shop_id AND c.phone = _guest_phone
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
  END IF;

  -- 20261124002250 (R4, F23 D1): ficha que JÁ existe não recebe nome,
  -- telefone nem e-mail de quem agenda. Antes o e-mail entrava quando a ficha
  -- não tinha: quem agendava com o telefone de outra pessoa e o próprio
  -- e-mail punha esse e-mail na ficha dela, e a ligação por canal
  -- (brizu_cadastro_ligar_canal, ao confirmar o e-mail) a ligava à conta de
  -- quem agendou. Só a ficha nova nasce com os dados do pedido.
  -- Ficha CRIADA aqui com quem agenda logado (a rota validou o token e
  -- book_appointment_guest_com_reserva marcou brizu.agendamento_conta) nasce
  -- ligada à conta SÓ quando o telefone do pedido é o telefone PROVADO da
  -- própria conta: prova de envio gravada para o valor ATUAL
  -- (private.brizu_cadastro_tem_prova, a mesma regra da ligação vigente,
  -- 20261124002130: carimbo *_sent_at sozinho não basta), comparado na forma
  -- nacional (brizu_cadastro_fone_nacional). Sem essa prova a ficha nasce sem conta: o token
  -- prova a conta, não o telefone digitado, e ligar sem prova deixava um
  -- usuário logado tomar o telefone de outra pessoa nesta loja (ela passava a
  -- receber phone_linked_to_account, e a reserva dela pelo WhatsApp caía na
  -- ficha ligada a ele). Achado ALTO do DeepSeek, rodada r4-2; decisão do
  -- orquestrador, 2026-12-09. Se a conta já tem ficha NESTA loja (outro
  -- telefone), a nova nasce sem conta, como antes (clients_shop_auth_user_uniq).
  -- O gatilho zz_brizu_ficha_liga_conta (ligação pelo e-mail do pedido) não
  -- liga esta ficha: só age com auth.uid() igual à conta achada, e esta função
  -- só é executável por service_role (a rota chama pelo supabaseAdmin, sem
  -- sessão de usuário: auth.uid() nulo). Rodada r4-3, achado do Codex; a
  -- verificação agendamento-cliente-com-conta cobre (caso 8d).
  IF _client IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _guest_phone, _normalized_email, NULL,
            CASE WHEN _conta_logada IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM auth.users u
                     WHERE u.id = _conta_logada
                       AND u.phone_confirmed_at IS NOT NULL
                       AND u.deleted_at IS NULL
                       AND NOT coalesce(u.is_anonymous, false)
                       AND u.is_sso_user IS NOT TRUE
                       AND private.brizu_cadastro_fone_nacional(u.phone)
                         = private.brizu_cadastro_fone_nacional(_guest_phone)
                       AND private.brizu_cadastro_tem_prova(u.id, 'phone',
                             private.brizu_cadastro_fone_nacional(_guest_phone)))
                  AND NOT EXISTS (
                    SELECT 1 FROM public.clients c
                     WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada)
                 THEN _conta_logada END)
    RETURNING id INTO _client;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes, agendado_por
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), ''),
    -- 20261124002330: quem agendou logado vê, remarca e cancela pelo /app
    -- (eh_agendamento_do_usuario) sem ganhar a ficha; WhatsApp e visitante: NULL
    _agendado_por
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
    -- clients_shop_auth_user_uniq: duas fichas novas da mesma conta ao mesmo
    -- tempo nesta loja; também é tentar de novo
    IF _restricao IN ('clients_shop_id_phone_key', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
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

-- book_appointment_whatsapp: a versão da 20261124001620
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

REVOKE ALL ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) TO service_role;

DROP FUNCTION IF EXISTS public.brizu_ficha_pelo_whatsapp(uuid, text);
DROP FUNCTION IF EXISTS private.brizu_fone_ambiguo(uuid, text);
DROP TABLE IF EXISTS public.clientes_telefone_conciliacao;
ALTER TABLE public.clients DROP COLUMN IF EXISTS telefone_em_conciliacao;
DROP FUNCTION IF EXISTS private.brizu_ficha_fone_canonico();
DROP FUNCTION IF EXISTS private.brizu_ficha_conciliacao_so_servidor();
DROP FUNCTION IF EXISTS private.brizu_f23_normalizar_fichas();
DROP FUNCTION IF EXISTS private.brizu_fone_nacional_valido(text);
DROP TABLE IF EXISTS private.brizu_f23_telefone_antes;
REVOKE EXECUTE ON FUNCTION private.brizu_cadastro_fone_nacional(text) FROM authenticated, service_role;
COMMENT ON FUNCTION private.brizu_cadastro_fone_nacional(text) IS NULL;

COMMIT;
