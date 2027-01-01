-- F23, pendências (G0 aprovado pelo orquestrador em 2026-12-17, fatia 2).
-- Cada função abaixo é a versão vigente com uma troca, marcada com o número
-- desta migração:
--   B1 book_appointment_guest (2440): a irmã marcada para conciliação, sem
--      conta, não recusa o número com phone_linked_to_account;
--   B2 book_appointment_whatsapp (2390): a repetição de uma reserva já gravada
--      com a mesma chave vem antes da recusa por telefone ambíguo;
--   B3 link_newly_verified_auth_user (2440): o ramo do cadastro por telefone
--      exige a conexão do Auth (session_user = 'supabase_auth_admin');
--   B4 brizu_cadastro_reprocessar_desarme (2440): valor atual ilegível marca a
--      pendência para conferência à mão, em vez de apagá-la;
--   B5 brizu_ficha_liga_sozinha (2870): a regra dos 12 meses (número reciclado)
--      vale também para a prova por SMS (decisão Q3); a ligação pelo cadastro
--      usa a regra desde o conserto da 2880 (R49);
--   B8 comentário em brizu_ficha_conciliacao_so_servidor (2390): por que o
--      service_role segue podendo tirar a marca (decisão Q2).
-- CREATE OR REPLACE mantém dono e permissões de cada função.
-- Rollback: docs/deploy/rollback/20261124002930-desfaz-pendencias-f23.sql
-- Prova: tests/sql/f23-pendencias.sql
BEGIN;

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
  -- 20261124002390: forma canônica do telefone (DDD + número)
  _fone text;
  _fone_provado boolean := false;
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
  -- 20261124002390: a ficha é procurada e gravada na forma canônica. O
  -- _guest_phone acima (dígitos e "+") continua no hash da chave de
  -- idempotência, como antes: repetição de pedido feito antes do deploy
  -- não vira idempotency_key_reused.
  _fone := private.brizu_cadastro_fone_nacional(_guest_phone);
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

  -- 20261124002390: só telefone do Brasil com DDD (decisão Q1 da F23).
  -- Conferido DEPOIS da chave de idempotência: a repetição de um pedido
  -- gravado antes do deploy recebe a resposta gravada (achado MÉDIO do
  -- DeepSeek, rodada 1)
  IF NOT private.brizu_fone_nacional_valido(_guest_phone) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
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
    -- 20261124002390: pela forma canônica (índice clients_shop_fone_nacional_uniq);
    -- ficha marcada para conciliação não é reaproveitada (a titular é)
    AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
    AND NOT c.telefone_em_conciliacao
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
          (_conta_logada IS NOT NULL
           AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
           AND private.brizu_fone_nacional_valido(c.phone)
           AND c.auth_user_id = _conta_logada)
          -- pela conversa: a mesma forma canônica da prova (20261124002390:
          -- a função no lugar do regex equivalente)
          OR (_telefone_da_conversa
              AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
              AND NOT c.telefone_em_conciliacao)
        )
      ORDER BY c.created_at
      LIMIT 1
      FOR UPDATE;
    END IF;

    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      -- 20261124002390: qualquer ficha da loja com o número, em qualquer
      -- formato gravado (trocar "11…" por "5511…" não contorna a recusa)
      -- Só fichas com número válido: a estrangeira "+7 999…" não bloqueia o
      -- brasileiro "79…" de mesmos dígitos (decisão do orquestrador)
      WHERE c.shop_id = _shop_id
        AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
        AND private.brizu_fone_nacional_valido(c.phone)
        -- 20261124002930 (F23, rodadas 5 a 8): a irmã marcada para conciliação,
        -- sem conta, não recusa o número (a titular trocou de número e ela
        -- ficou com o antigo); a ficha nova entra e a conciliação a revê
        AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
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
  -- 20261124002390 (decisão Q2 da F23): a ficha NOVA criada por conta logada
  -- com telefone SEM prova nasce sem e-mail: o e-mail da conta não vai para a
  -- ficha de um número que ela não provou ser dela (e a ligação por canal não
  -- tem por onde religá-la depois). Sem login, o e-mail digitado entra, como
  -- antes.
  IF _client IS NULL THEN
    _fone_provado := _conta_logada IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM auth.users u
                     WHERE u.id = _conta_logada
                       AND u.phone_confirmed_at IS NOT NULL
                       AND u.deleted_at IS NULL
                       AND NOT coalesce(u.is_anonymous, false)
                       AND u.is_sso_user IS NOT TRUE
                       AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
                       AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone));
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _fone,
            CASE WHEN _conta_logada IS NOT NULL AND NOT _fone_provado THEN NULL
                 ELSE _normalized_email END,
            NULL,
            CASE WHEN _fone_provado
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
    -- 20261124002390: o único do telefone passou a ser clients_shop_fone_nacional_uniq
    IF _restricao IN ('clients_shop_fone_nacional_uniq', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$function$;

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
  _repeticao_viva boolean := false;
BEGIN
  IF _conversation_id IS NULL OR length(trim(_conversation_id)) = 0 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conversation_id_required'::text;
    RETURN;
  END IF;

  -- 20261124002390: na dúvida, falha fechada (decisão do orquestrador,
  -- 2026-12-10). Telefone ambíguo com uma ficha estrangeira de mesmos
  -- dígitos (conversa antiga com 55 posto por tamanho) não agenda, não
  -- reaproveita nem cria ficha: a conversa vai para o atendimento humano e
  -- quem chamou responde ao cliente de forma neutra (achado ALTO do Codex,
  -- rodada 5)
  -- 20261124002930 (F23, rodadas 5 a 8): a repetição de uma reserva já
  -- gravada com esta chave, nesta loja e ainda viva (não cancelada nem falta),
  -- vai para a guest, que devolve a gravada (ou idempotency_key_reused); a
  -- recusa por ambiguidade fica para pedido novo. Na mesma ordem de travas da
  -- guest (a da chave, depois a linha da reserva FOR SHARE): um cancelamento
  -- concorrente espera, e a guest vê a reserva viva e não reserva de novo
  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));
    PERFORM 1
       FROM public.idempotency_keys i
       JOIN public.appointments a ON a.id = nullif(i.response_body ->> 'appointment_id', '')::uuid
      WHERE i.key = _idempotency_key
        AND i.scope = 'public_booking'
        AND i.expires_at > now()
        AND coalesce((i.response_body ->> 'ok')::boolean, false)
        AND i.response_body ->> 'shop_id' = _shop_id::text
        AND a.shop_id = _shop_id
        AND a.status NOT IN ('canceled', 'no_show')
        FOR SHARE OF a;
    _repeticao_viva := FOUND;
  END IF;
  IF private.brizu_fone_nacional_valido(_guest_phone)
     AND private.brizu_fone_ambiguo(_shop_id, private.brizu_cadastro_fone_nacional(_guest_phone))
     AND NOT _repeticao_viva THEN
    UPDATE public.whatsapp_conversations w
       SET human_requested = true, human_requested_at = now()
     WHERE w.id::text = trim(_conversation_id) AND w.shop_id = _shop_id;
    -- sem a conversa marcada (apagada, de outra loja), quem chamou não
    -- pode prometer a equipe (achado ALTO do DeepSeek, rodada 7)
    IF NOT FOUND THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'telefone_ambiguo_sem_conversa'::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'telefone_ambiguo'::text;
    RETURN;
  END IF;

  -- telefone comprovado pela conversa: ela é desta loja e o número do remetente
  -- (whatsapp_conversations.phone, do webhook de entrada) é o do pedido. Compara
  -- só dígitos, sem o 55 do país. Marca só nesta chamada; limpa logo depois.
  -- 20261124002390: a forma canônica da ficha (a função, no lugar do regex
  -- equivalente) e só número do Brasil válido.
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_conversations w
     WHERE w.id::text = trim(_conversation_id)
       AND w.shop_id = _shop_id
       AND private.brizu_fone_nacional_valido(_guest_phone)
       -- o remetente do WhatsApp vem sempre com o DDI: só o 55 (Brasil) prova
       -- um telefone de ficha; estrangeiro de 11 dígitos (+7 999…) não vira
       -- DDD 79 (achado ALTO do DeepSeek, rodada 1)
       AND regexp_replace(coalesce(w.phone, ''), '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
       AND private.brizu_cadastro_fone_nacional(w.phone)
           = private.brizu_cadastro_fone_nacional(_guest_phone)
       -- ambíguo com ficha estrangeira de mesmos dígitos: não prova
       -- (conversa antiga com 55 posto por tamanho; decisão do orquestrador)
       AND NOT private.brizu_fone_ambiguo(_shop_id, private.brizu_cadastro_fone_nacional(_guest_phone))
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

CREATE OR REPLACE FUNCTION public.link_newly_verified_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _troca_email boolean;
  _troca_fone boolean;
BEGIN
  -- troca de e-mail ou de telefone em QUALQUER passo: o carimbo de envio
  -- antigo era do valor antigo e não prova o novo ("requer prova nova"). Só a
  -- troca de telefone confirmada no MESMO UPDATE com o código enviado para o
  -- número novo (phone_change_sent_at + phone_change) prova o telefone.
  IF nullif(OLD.email, '') IS NOT NULL
     AND lower(OLD.email) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
  END IF;
  IF nullif(regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g'), '') IS NOT NULL
     AND regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
     AND NOT (NEW.phone_confirmed_at IS NOT NULL
              -- 20261124002440 (R43): só a conexão do Auth prova pela troca
              AND session_user = 'supabase_auth_admin'
              AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
              AND OLD.phone_change_sent_at <= NEW.phone_confirmed_at
              AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
  END IF;
  -- o carimbo de envio do CADASTRO (confirmation_sent_at) foi para o valor de
  -- antes de uma troca: com a marca de troca no canal (inclusive de um UPDATE
  -- anterior, numa troca em duas etapas), ele não prova o valor atual. Só o
  -- código da troca de telefone (phone_change_sent_at) supera essa marca.
  -- (a marca fica na coluna própria, que nenhum handler de falha sobrescreve)
  _troca_email := EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                           WHERE p.user_id = NEW.id AND p.canal = 'email' AND p.marca LIKE 'troca%'
                             AND p.desistiu_em IS NOT NULL);
  _troca_fone := EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                          WHERE p.user_id = NEW.id AND p.canal = 'phone' AND p.marca LIKE 'troca%'
                            AND p.desistiu_em IS NOT NULL);
  -- e-mail: a PRIMEIRA confirmação do MESMO e-mail que recebeu o link, com o
  -- envio anterior à confirmação (prova de envio)
  IF NEW.email_confirmed_at IS NOT NULL THEN
    IF OLD.email_confirmed_at IS NULL
       AND OLD.confirmation_sent_at IS NOT NULL AND OLD.email IS NOT NULL
       AND OLD.confirmation_sent_at <= NEW.email_confirmed_at
       AND lower(OLD.email) = lower(NEW.email) THEN
      -- prova gravada e, com senha, conta desarmada (pré-sequestro); só então liga
      IF NEW.is_sso_user IS NOT TRUE AND NOT _troca_email
         AND private.brizu_cadastro_provar(NEW.id, 'email', nullif(lower(btrim(NEW.email)), ''),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'email', true);
      END IF;
    ELSIF lower(coalesce(OLD.email, '')) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
      -- troca de e-mail: o link vai para o e-mail novo e QUALQUER UM que clica
      -- confirma; quem pediu a troca (e tem a sessão) não prova nada
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
    END IF;
  END IF;
  -- telefone: código enviado por SMS para ESSE número e digitado na sessão, com
  -- o envio anterior à confirmação (no cadastro por telefone ou na troca)
  IF NEW.phone_confirmed_at IS NOT NULL THEN
    IF regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
       AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
       AND OLD.phone_change_sent_at <= NEW.phone_confirmed_at
       AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
       -- 20261124002440 (R43): só a conexão do Auth (SQL de administrador
       -- montando o mesmo padrão não prova nem liga)
       AND session_user = 'supabase_auth_admin' THEN
      -- troca com o código enviado para o número NOVO: prova o número novo
      -- (supera inclusive uma marca de troca anterior). SEM desarme (decisão do
      -- orquestrador, rodada 4): na troca, quem digita o código é o próprio
      -- titular da sessão — não há pré-sequestro — e apagar senha, MFA e
      -- vínculos aqui ajudaria quem tem uma sessão roubada a tomar a conta
      IF NEW.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           false) THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF OLD.phone_confirmed_at IS NULL
          -- (confirmation_sent_at prova o telefone só no cadastro POR telefone:
          -- em conta com e-mail ele é o carimbo do link do e-mail)
          AND OLD.confirmation_sent_at IS NOT NULL AND coalesce(OLD.email, '') = ''
          AND OLD.confirmation_sent_at <= NEW.phone_confirmed_at
          AND OLD.phone IS NOT NULL
          AND regexp_replace(OLD.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
          -- 20261124002930 (R43, BAIXO da 2440): só a conexão do Auth; o mesmo
          -- padrão de campos montado por SQL de administrador não prova nem liga
          AND session_user = 'supabase_auth_admin' THEN
      -- código do cadastro, digitado: prova, a não ser que o número tenha sido
      -- trocado depois do envio (marca de troca)
      IF NEW.is_sso_user IS NOT TRUE AND NOT _troca_fone
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF OLD.phone_confirmed_at IS NOT NULL
          AND NEW.phone_confirmed_at > OLD.phone_confirmed_at
          AND coalesce(OLD.email, '') = ''
          AND OLD.phone IS NOT NULL
          AND regexp_replace(OLD.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
          -- código enviado DEPOIS da última confirmação e consumido neste UPDATE
          AND OLD.confirmation_sent_at IS NOT NULL
          AND OLD.confirmation_sent_at > OLD.phone_confirmed_at
          AND OLD.confirmation_sent_at <= NEW.phone_confirmed_at
          AND coalesce(OLD.confirmation_token, '') <> '' AND coalesce(NEW.confirmation_token, '') = ''
          -- só o próprio GoTrue (a conexão do Auth): o mesmo padrão de campos
          -- montado pelo SQL do painel, por manutenção ou por outro serviço não
          -- vale como prova (achado do Codex)
          AND session_user = 'supabase_auth_admin' THEN
      -- entrada por código numa conta já confirmada: só age se ainda não há
      -- prova do número atual (contas de antes da 002130); o código enviado
      -- agora para o número atual supera inclusive uma marca de troca
      IF NEW.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND NOT private.brizu_cadastro_tem_prova(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone))
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
      -- telefone trocado sem código para ele (confirmação automática): não liga
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_reprocessar_desarme()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _p record;
  _atual text;
  _senha text;
  _total integer := 0;
BEGIN
  FOR _p IN SELECT p.user_id, p.canal, p.valor, p.desarme_falhou_em, p.senha_na_falha
              FROM private.brizu_cadastro_ligacao_pendente AS p
             WHERE p.marca = 'desarme falhou' AND p.desistiu_em IS NOT NULL AND p.valor IS NOT NULL
             ORDER BY p.atualizado_em
  LOOP
    BEGIN
      _atual := NULL;
      _senha := NULL;
      SELECT CASE WHEN _p.canal = 'email' THEN nullif(lower(btrim(u.email)), '')
                  ELSE private.brizu_cadastro_fone_da_conta(u.phone) END,
             md5(coalesce(u.encrypted_password, ''))
        INTO _atual, _senha
        FROM auth.users AS u
       WHERE u.id = _p.user_id AND u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
         AND ((_p.canal = 'email' AND u.email_confirmed_at IS NOT NULL)
           OR (_p.canal = 'phone' AND u.phone_confirmed_at IS NOT NULL))
         FOR UPDATE OF u;
      -- 20261124002930 (R43, BAIXO da 2440): a conta existe e está confirmada,
      -- mas o valor atual não se lê (telefone fora do padrão): não apaga a
      -- pendência como "valor mudou"; marca para a conferência à mão
      IF FOUND AND _atual IS NULL THEN
        UPDATE private.brizu_cadastro_ligacao_pendente
           SET marca = 'valor ilegível; conferir à mão',
               ultimo_erro = 'requer conferência: o valor atual da conta não se lê', atualizado_em = now()
         WHERE user_id = _p.user_id AND canal = _p.canal AND marca = 'desarme falhou';
        CONTINUE;
      END IF;
      -- o valor mudou (ou a conta sumiu): a prova antiga não vale mais
      IF _atual IS DISTINCT FROM _p.valor THEN
        DELETE FROM private.brizu_cadastro_ligacao_pendente
         WHERE user_id = _p.user_id AND canal = _p.canal AND marca = 'desarme falhou';
        CONTINUE;
      END IF;
      -- a senha não é mais a da falha (ou a falha não a registrou): não apaga
      -- nem liga; sai do reprocesso com uma marca própria
      IF _p.senha_na_falha IS NULL OR _p.desarme_falhou_em IS NULL OR _senha IS DISTINCT FROM _p.senha_na_falha THEN
        UPDATE private.brizu_cadastro_ligacao_pendente
           SET marca = 'senha mudou depois da falha do desarme',
               ultimo_erro = 'requer prova nova: senha mudou depois da falha do desarme', atualizado_em = now()
         WHERE user_id = _p.user_id AND canal = _p.canal AND marca = 'desarme falhou';
        CONTINUE;
      END IF;
      PERFORM private.brizu_cadastro_registrar_prova(_p.user_id, _p.canal, _p.valor);
      PERFORM private.brizu_cadastro_desarmar_conta(_p.user_id);
      -- pendência reaberta com o instante da falha: a ligação vai pela rotina,
      -- que só pega fichas criadas até aí
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, valor, criado_em)
      VALUES (_p.user_id, _p.canal, _p.valor, _p.desarme_falhou_em)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET valor = EXCLUDED.valor, criado_em = EXCLUDED.criado_em, desistiu_em = NULL, marca = NULL,
            tentativas = 0, ultimo_erro = NULL, atualizado_em = now();
      _total := _total + private.brizu_cadastro_ligar(_p.user_id, _p.canal);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: reprocesso do desarme da conta % (%) falhou de novo (%)', _p.user_id, _p.canal, SQLSTATE;
    END;
  END LOOP;
  RETURN _total;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_ficha_liga_sozinha(_client uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  -- 20261124002930 (decisão Q3 do orquestrador): a regra do número reciclado
  -- vale para toda prova de telefone, por SMS ou por WhatsApp
  SELECT NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
                      WHERE p.user_id = _uid AND p.canal = 'phone')
      OR NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = _client)
      OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                  WHERE f.client_id = _client AND f.criado_em > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.client_id = _client AND a.status = 'completed'
                    AND a.starts_at > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.comandas AS k
                  WHERE k.client_id = _client AND k.status = 'closed'
                    AND k.closed_at > now() - interval '12 months')
$$;

-- B8 (decisão Q2 do orquestrador): o servidor continua podendo tirar a marca
COMMENT ON FUNCTION private.brizu_ficha_conciliacao_so_servidor() IS
  'Brizu F23: pela API ninguém marca nem desmarca clients.telefone_em_conciliacao. O service_role (o servidor) continua podendo, de propósito: a revisão da 20261124002840 roda como definer e tira a marca de quem ficou como único dono do número (risco aceito, decisão do orquestrador de 2026-12-17).';

COMMIT;
