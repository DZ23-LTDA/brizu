-- PLANO-BRIZU R4 (F23): o cliente não troca mais o telefone nem a conta da
-- própria ficha pela API. Proteção provisória até a troca verificada por código
-- (F23, passo 2).
--
-- Antes: a política "Cli: public booking self update" deixava o dono da ficha
-- (auth_user_id ou user_id = auth.uid()) fazer UPDATE de qualquer coluna com
-- privilégio, e nenhum gatilho voltava o phone. Um cliente trocava o telefone
-- da ficha por chamada direta à API (a tela /app/perfil já não deixa) e o
-- número de OUTRA pessoa passava a receber as mensagens da loja (LGPD). O
-- vínculo auth_user_id também podia ser gravado pelo próprio cliente quando o
-- e-mail ou o telefone confirmado batia com a ficha.
--
-- Agora:
--  1. gatilho BEFORE INSERT OR UPDATE "a0_brizu_ficha_telefone_e_conta" (roda
--     antes das guardas que voltam colunas em silêncio, como
--     clients_self_update_guard) recusa com 42501 e motivo estável:
--       - 'ficha_nasce_sem_conta': INSERT com auth_user_id ou user_id (a
--         ligação na criação é do servidor, com prova; rodada r4-3);
--       - 'ficha_do_cliente_so_muda_o_nome': quem não é da equipe da loja
--         (public.is_shop_staff), ou seja, o cliente dono da ficha, só muda o
--         nome; a linha nova é comparada à antiga sem a coluna name, e qualquer
--         outra diferença (shop_id, id, email, phone, auth_user_id, user_id e
--         colunas futuras) é recusada. Lista do que é permitido, decisão do
--         orquestrador 2026-12-09 (achado ALTO do DeepSeek, rodada r4-1);
--       - 'ficha_conta_imutavel': a equipe muda auth_user_id ou user_id (o
--         vínculo feito pelo servidor, no gatilho zz_brizu_ficha_liga_conta,
--         roda depois e não passa por aqui);
--       - 'telefone_de_ficha_com_conta_exige_codigo': a equipe troca o phone
--         de ficha COM conta (F23: só o titular, com código; nenhuma tela
--         trocava o telefone de ficha existente). Ficha sem conta: a equipe
--         troca o telefone como antes;
--     a regra vale só para a escrita direta pela API (current_user
--     authenticated ou anon; a função é SECURITY INVOKER). service_role, os
--     papéis de sistema e as funções SECURITY DEFINER do servidor, que mudam a
--     ficha na sessão do cliente com regra própria (book_appointment_guest,
--     dz23_reactivate_client_on_appointment, recalc_client_reliability,
--     upsert_public_booking_client, link_clients_to_auth_user), passam;
--  2. privilégio de coluna: authenticated perde o UPDATE de tabela em
--     public.clients e recebe UPDATE só nas colunas atuais, menos auth_user_id
--     e user_id (phone continua com privilégio: a equipe edita ficha sem conta;
--     a regra fica no gatilho).
BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_ficha_telefone_e_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- só a escrita direta pela API (PostgREST como authenticated/anon, ou função
  -- SECURITY INVOKER chamada por eles). Dentro de função SECURITY DEFINER do
  -- servidor (agendamento, desarquivar ao agendar, contadores de presença,
  -- vínculo de conta), current_user é o dono da função e a regra de negócio
  -- dela vale; service_role e os papéis de sistema também passam por aqui.
  -- Por isso esta função é SECURITY INVOKER: current_user aqui é quem escreve.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- INSERT pela API (achado da rodada r4-3): a ficha nasce sem conta. A
  -- política "Cli: staff write" deixava a equipe criar ficha já com
  -- auth_user_id/user_id de qualquer pessoa (a conta passava a ver os
  -- agendamentos daquele telefone). A ligação na criação é só do servidor
  -- (book_appointment_guest, com o telefone provado) e do gatilho
  -- zz_brizu_ficha_liga_conta, que roda depois deste (ordem alfabética) com
  -- as regras de prova da 20261124002020.
  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL OR NEW.user_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_nasce_sem_conta';
    END IF;
    RETURN NEW;
  END IF;

  -- quem não é da equipe da loja (o cliente, dono da ficha): lista do que é
  -- permitido, não do que é proibido. Só o nome muda; qualquer outra coluna,
  -- inclusive as que vierem a existir, fica como estava. updated_at fica de
  -- fora da comparação: é carimbo mantido por gatilho, e um gatilho que o
  -- carimbe antes deste (ordem alfabética) não pode recusar o nome.
  IF auth.uid() IS NULL OR public.is_shop_staff(OLD.shop_id, auth.uid()) IS NOT TRUE THEN
    IF (to_jsonb(NEW) - 'name' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'name' - 'updated_at') THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_do_cliente_so_muda_o_nome';
    END IF;
    RETURN NEW;
  END IF;

  -- a equipe: a conta da ficha nunca muda, e o telefone de ficha com conta
  -- também não (F23: só o titular, com código)
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_conta_imutavel';
  END IF;

  IF NEW.phone IS DISTINCT FROM OLD.phone
     AND (OLD.auth_user_id IS NOT NULL OR OLD.user_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'telefone_de_ficha_com_conta_exige_codigo';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.brizu_ficha_telefone_e_conta() IS
  'Brizu: pela API, a ficha nasce sem conta; o cliente (quem não é da equipe) só muda o nome; a equipe não muda auth_user_id/user_id nem o telefone de ficha com conta (troca verificada na F23). PLANO-BRIZU R4.';

REVOKE ALL ON FUNCTION private.brizu_ficha_telefone_e_conta() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a0_brizu_ficha_telefone_e_conta ON public.clients;
CREATE TRIGGER a0_brizu_ficha_telefone_e_conta
  BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_telefone_e_conta();

-- privilégio de coluna: UPDATE em tudo que existe hoje, menos o vínculo com a
-- conta e o id (chave da ficha; nenhuma tela o troca). shop_id continua no
-- privilégio porque o upsert da equipe (customers-core) o manda no SET, e
-- clients_self_update_guard já o devolve ao valor antigo para qualquer sessão.
REVOKE UPDATE ON public.clients FROM authenticated;
DO $$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.clients'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attname NOT IN ('id', 'auth_user_id', 'user_id');
  EXECUTE format('GRANT UPDATE (%s) ON public.clients TO authenticated', v_colunas);
END $$;

-- 3. O próprio cliente volta a salvar a ficha (o nome, em /app/perfil).
-- A política restritiva dz23_write_gate de clients exigia dz23_can_write(shop_id),
-- e dz23_can_write lê dz23_plan_state, que só responde à dona e a membros da
-- loja: para o CLIENTE vinha falso, e nenhum UPDATE dele na própria ficha passava
-- (nem o nome). Agora a trava se divide no padrão das outras tabelas
-- (dz23_write_gate_insert / _update):
--  - INSERT: como antes, só com dz23_can_write;
--  - UPDATE: dz23_can_write OU (a ficha é do próprio cliente E a loja aceita
--    escrita), pela função estreita private.brizu_loja_aceita_escrita, que
--    devolve só o booleano (o plano da loja não fica exposto ao cliente).
-- SELECT e DELETE seguem sem trava restritiva (antes a política FOR ALL tinha
-- USING true, que não restringia nenhum dos dois: 20261124000000, linha
-- "CREATE POLICY dz23_write_gate ON public.clients AS RESTRICTIVE TO
-- authenticated USING (true) WITH CHECK (...)"; nenhuma migração posterior a
-- alterou). O gatilho acima limita o
-- cliente ao nome.
CREATE OR REPLACE FUNCTION private.brizu_loja_aceita_escrita(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(
    (SELECT a.access IN ('FULL', 'TRIAL', 'GRACE') FROM private.brizu_plano_acesso(_shop_id) a),
    false
  )
$$;

COMMENT ON FUNCTION private.brizu_loja_aceita_escrita(uuid) IS
  'Brizu: a loja aceita escrita (plano FULL, TRIAL ou GRACE)? Só o booleano, para a trava de escrita da ficha do próprio cliente. PLANO-BRIZU R4.';

REVOKE ALL ON FUNCTION private.brizu_loja_aceita_escrita(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.brizu_loja_aceita_escrita(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS dz23_write_gate ON public.clients;
DROP POLICY IF EXISTS dz23_write_gate_insert ON public.clients;
DROP POLICY IF EXISTS dz23_write_gate_update ON public.clients;

CREATE POLICY dz23_write_gate_insert ON public.clients
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.dz23_can_write(shop_id));

CREATE POLICY dz23_write_gate_update ON public.clients
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (
    public.dz23_can_write(shop_id)
    OR (
      (auth_user_id = (SELECT auth.uid()) OR user_id = (SELECT auth.uid()))
      AND private.brizu_loja_aceita_escrita(shop_id)
    )
  );

-- 4. A mesma porta por outro caminho: ligar a conta a ficha alheia.
-- Inventário (pg_proc, 2026-12-09) das funções SECURITY DEFINER que gravam em
-- public.clients e de quem as alcança com EXECUTE de anon/authenticated:
--   - dz23_set_client_archived (authenticated): só a dona principal da loja,
--     só archived_at/archived_by/updated_at. Sem parâmetro de telefone, e-mail
--     ou vínculo. Fica.
--   - link_current_auth_user_clients (authenticated, chamada pelo app a cada
--     login) -> link_clients_to_auth_user: liga ficha à conta da sessão pelo
--     e-mail/telefone "confirmado" em auth.users, sem prova de posse do canal
--     (a confirmação automática do Auth conta como confirmada: cadastrar o
--     e-mail de um cliente ligava a ficha dele). É o buraco que a
--     20261124002020 fechou na ligação por canal (brizu_cadastro_canal_provado)
--     e que seguia aberto por aqui. Passa a ser só do dono, como
--     link_clients_to_auth_user; o app deixa de chamá-la (a ligação com prova
--     segue pelos gatilhos de cadastro e por zz_brizu_ficha_liga_conta; a
--     "vincular minha ficha" com código vem na F23).
--     Consequência aceita (orquestrador, 2026-12-09): quem entra no app com
--     e-mail confirmado deixa de ver as fichas antigas da loja que ainda não
--     estavam ligadas à conta; a volta vem pela "vincular minha ficha" com
--     código (F23, logo depois da forma canônica do telefone). Até lá o botão
--     "vincular" de /app/perfil fica escondido: chamava link_my_client_records,
--     que só service_role executa (botão morto desde o schema inicial).
--     Agendamento feito logado: a ficha CRIADA na chamada nasce ligada à conta
--     só com o telefone provado da conta (item 5); sem prova, ou numa ficha
--     antiga sem conta, o agendamento aparece no /app de quem agendou pela
--     coluna agendado_por (20261124002260, que sobe junto com esta);
--   - book_appointment_guest gravava o e-mail do pedido em ficha que já
--     existia sem e-mail: corrigida no item 5 abaixo (F23 D1);
--   - book_appointment_guest, upsert_public_booking_client,
--     link_my_client_records, recalc_client_reliability,
--     dz23_reactivate_client_on_appointment, private.brizu_cadastro_ligar_canal
--     e quem as chama: nenhuma com EXECUTE de anon ou authenticated (as de
--     gatilho rodam em appointments/auth.users com regra própria).
REVOKE ALL ON FUNCTION public.link_current_auth_user_clients() FROM PUBLIC, anon, authenticated, service_role;

-- 5. Agendamento não grava em ficha que já existe (F23 D1). A versão vigente
-- (20261124001760) é a mesma, menos o UPDATE do e-mail; ver o comentário no
-- corpo. Assinatura, dono e privilégios não mudam (CREATE OR REPLACE).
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
    -- clients_shop_auth_user_uniq: duas fichas novas da mesma conta ao mesmo
    -- tempo nesta loja; também é tentar de novo
    IF _restricao IN ('clients_shop_id_phone_key', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$function$;

COMMIT;
