-- Prova da 20261124003436, freio A: teto de horários por número e pagamento que venceu.
--   A1 o quarto horário sem entrar na conta é recusado; o outro número segue marcando;
--   A2 a ficha COM conta não muda a resposta: horário marcado na conta não entra na contagem;
--   A3 cobrança vencida: o mesmo horário espera, outro horário não; duas no dia recusam; outra loja não é afetada;
--      cobrança que não abriu, falha do provedor e pagamento atrasado não contam;
--   A4 a Sofia conta no mesmo teto e passa a conversa para a equipe; ficha com conta não tem teto;
--   A5 horário marcado pelo WhatsApp não gasta o limite de mensagens da página.
-- Freio B: número bloqueado.
--   B1 oito papéis, um a um, em ver, bloquear e desbloquear;
--   B2 fecha a página (com e sem conta), a conta do cliente e a Sofia; o já marcado fica; outra loja não é afetada;
--   B3 a mensagem do bloqueado não vira chamado nem aviso, e desbloquear vale na hora;
--   B4 trocar o telefone leva o bloqueio e solta o número antigo; vencido, não vale e é descartado;
--   B5 cópia do titular e anonimização; B6 conta nova pela 3378 não herda.
-- C: aviso de muita reserva sem conta: 10 na hora ou o dobro do dia mais cheio; quem recebe, papel a papel.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- Conexão nova: ninguém disse quem é, e nenhuma configuração foi escrita ainda. Quem decide permissão responde falso, nunca
-- nulo. Tem de ser a primeira prova do arquivo: depois do primeiro set_config a configuração existe, vazia
DO $$
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  PERFORM pg_temp.confere(public.is_shop_staff(gen_random_uuid(), auth.uid()) IS FALSE
    AND public.brizu_gerencia_da_loja(gen_random_uuid(), auth.uid()) IS FALSE
    AND public.brizu_gerencia_da_loja(NULL, NULL) IS FALSE, 'conexão nova: o papel na loja não respondeu falso');
  PERFORM pg_temp.confere(public.brizu_numero_bloqueado(gen_random_uuid(), '11933334362') IS FALSE
    AND public.brizu_numero_bloqueado(NULL, NULL) IS FALSE
    AND private.brizu_numero_bloqueado(NULL, NULL, NULL) IS FALSE
    AND private.brizu_deixou_vencer(gen_random_uuid()) IS FALSE, 'conexão nova: bloqueio ou vencimento não respondeu falso');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_avisos_do_sino(gen_random_uuid())), 'conexão nova: o sino respondeu');
  BEGIN
    PERFORM public.brizu_bloquear_ficha(gen_random_uuid(), 'faltas');
    RAISE EXCEPTION 'FALHOU: conexão nova: bloquear foi aceito';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('loja'), ('prof'), ('serv'), ('conta'), ('com'), ('sem'), ('conversa'), ('outra');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- a partir das 9h de daqui a 5 dias, no relógio da loja; cada _n é um horário
CREATE FUNCTION pg_temp.hora(_n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $f$
  SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 9 hours'
          + make_interval(mins => 30 * _n)) AT TIME ZONE 'America/Sao_Paulo'
$f$;
CREATE FUNCTION pg_temp.pagina(_fone text, _n integer, OUT ok boolean, OUT appointment_id uuid, OUT client_id uuid, OUT error text)
LANGUAGE sql AS $f$
  SELECT * FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.hora(_n), pg_temp.hora(_n) + interval '30 minutes',
    'Quem Reservou', _fone, NULL, NULL, NULL, NULL)
$f$;
CREATE FUNCTION pg_temp.sofia(_ficha uuid, _n integer) RETURNS record LANGUAGE plpgsql AS $f$
DECLARE v_msg uuid; r record;
BEGIN
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), 'inbound', 'pode marcar', clock_timestamp()) RETURNING id INTO v_msg;
  SELECT s.ok, s.erro, s.reserva_id INTO r FROM public.sofia_reservar_por_mensagem(v_msg, gen_random_uuid(),
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), _ficha,
    pg_temp.hora(_n), pg_temp.hora(_n) + interval '30 minutes', 50, NULL, NULL, false) s;
  RETURN r;
END $f$;
-- a cobrança do horário acabou em _status; por padrão, abriu e a pessoa deixou vencer
CREATE FUNCTION pg_temp.venceu(_horario uuid, _status text DEFAULT 'EXPIRED', _sessao text DEFAULT 'cs', _motivo text DEFAULT NULL,
  _pago timestamptz DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, status, provider, idempotency_key,
                                        provider_checkout_session_id, failure_reason, paid_at)
  VALUES (pg_temp.id('loja'), _horario, 5000, 'PIX', _status, 'STRIPE', 'agendamento:' || _horario || ':1',
          _sessao || '_' || _horario, _motivo, _pago);
  UPDATE public.appointments SET status = 'canceled', cancellation_reason = 'pagamento_online_nao_concluido',
         cancelled_at = now() WHERE id = _horario
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3436-' || nome || '-' || id || '@teste.invalid' FROM ids WHERE nome IN ('dona', 'conta');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, marketplace_visible, bookings_enabled, city, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Teste 3436', 'teste-3436-' || pg_temp.id('loja'), 'America/Sao_Paulo',
          now() + interval '20 days', true, true, 'Prova', ARRAY['barbearia']);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT pg_temp.id('loja'), d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'P1', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (pg_temp.id('serv'), pg_temp.id('loja'), 'Corte', 50, 30, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'));
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
  VALUES (pg_temp.id('com'), pg_temp.id('loja'), 'Com Conta', '11933334361', pg_temp.id('conta')),
         (pg_temp.id('sem'), pg_temp.id('loja'), 'Sem Conta', '11933334362', NULL);
  INSERT INTO public.whatsapp_conversations (id, shop_id, phone) VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), '5511933334362');
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- A1 e A2: número novo e número de cliente com conta, que já tem 3 horários marcados na conta
DO $$
DECLARE v_fone text; r record; n integer := 0; i integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('com'),
         pg_temp.hora(0) + make_interval(days => d), pg_temp.hora(1) + make_interval(days => d), 'confirmed', 50
    FROM generate_series(1, 3) d;
  SET LOCAL session_replication_role = origin;
  FOREACH v_fone IN ARRAY ARRAY['11933334360', '11933334361'] LOOP
    FOR i IN 1..3 LOOP
      SELECT * INTO r FROM pg_temp.pagina(v_fone, n);
      PERFORM pg_temp.confere(r.ok, format('A1: %s, horário %s de 3 recusado: %s', v_fone, i, r.error));
      n := n + 1;
    END LOOP;
    SELECT * INTO r FROM pg_temp.pagina(v_fone, n);
    PERFORM pg_temp.confere(NOT r.ok AND r.error = 'limite_do_numero' AND r.client_id IS NULL,
      format('A1: o quarto horário de %s devolveu %s', v_fone, coalesce(r.error, 'ok')));
  END LOOP;
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334369', n) p), 'A1: o teto de um número travou outro');
END $$;

-- A3
DO $$
DECLARE r record; v_um uuid;
BEGIN
  SELECT * INTO r FROM pg_temp.pagina('11933334363', 10);
  v_um := r.appointment_id;
  PERFORM pg_temp.venceu(v_um);
  PERFORM pg_temp.confere((SELECT p.error FROM pg_temp.pagina('11933334363', 10) p) = 'limite_do_numero',
    'A3: segurou de novo o horário que acabou de vencer');
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334364', 10) p), 'A3: o horário vencido ficou preso para os outros');
  SELECT * INTO r FROM pg_temp.pagina('11933334363', 12);
  PERFORM pg_temp.confere(r.ok, 'A3: outro horário devia ser aceito');
  PERFORM pg_temp.venceu(r.appointment_id, 'FAILED', 'cs', 'payment_intent_payment_attempt_expired');
  PERFORM pg_temp.confere((SELECT p.error FROM pg_temp.pagina('11933334363', 14) p) = 'limite_do_numero',
    'A3: dois vencidos no dia não seguraram o terceiro');
  -- no dia seguinte volta ao normal
  UPDATE public.appointments SET cancelled_at = now() - interval '2 days' WHERE cancellation_reason = 'pagamento_online_nao_concluido';
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334363', 14) p), 'A3: o vencimento de anteontem ainda conta');
END $$;

-- A3, o que não conta: três vezes cada, no mesmo horário e no mesmo dia
DO $$
DECLARE r record; v_caso text; i integer; n integer := 0;
BEGIN
  FOREACH v_caso IN ARRAY ARRAY['nao_abriu', 'provedor', 'pago_depois', 'sem_cobranca'] LOOP
    n := n + 1;
    FOR i IN 1..3 LOOP
      SELECT * INTO r FROM pg_temp.pagina('1193333437' || n, 15);
      PERFORM pg_temp.confere(r.ok, format('A3: %s contou como vencido na volta %s: %s', v_caso, i, r.error));
      CASE v_caso
        WHEN 'nao_abriu' THEN PERFORM pg_temp.venceu(r.appointment_id, 'CANCELLED', NULL);
        WHEN 'provedor' THEN PERFORM pg_temp.venceu(r.appointment_id, 'FAILED', 'cs', 'processing_error');
        WHEN 'pago_depois' THEN PERFORM pg_temp.venceu(r.appointment_id, 'REFUNDED', 'cs', NULL, now());
        ELSE UPDATE public.appointments SET status = 'canceled', cancellation_reason = 'pagamento_online_nao_concluido',
                    cancelled_at = now() WHERE id = r.appointment_id;
      END CASE;
    END LOOP;
  END LOOP;
END $$;

-- a conta é por estabelecimento: o número travado aqui marca em outro
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT p.error FROM pg_temp.pagina('11933334360', 16) p) = 'limite_do_numero', 'o número já não está travado aqui');
  PERFORM pg_temp.confere(private.brizu_freio_do_numero(pg_temp.id('outra'), '11933334360', pg_temp.id('prof'),
    pg_temp.hora(16), pg_temp.hora(17)) IS NULL, 'o teto de um estabelecimento valeu em outro');
END $$;

-- A4 e A5
DO $$
DECLARE r record; i integer; v_ultimo uuid;
BEGIN
  FOR i IN 20..22 LOOP
    SELECT * INTO r FROM pg_temp.sofia(pg_temp.id('sem'), i) AS (ok boolean, erro text, reserva_id uuid);
    PERFORM pg_temp.confere(r.ok, format('A4: a Sofia não marcou o horário %s: %s', i, r.erro));
    v_ultimo := r.reserva_id;
  END LOOP;
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.confere(public.brizu_aviso_da_reserva_liberado(v_ultimo, 'tipo' || i), 'A5: o WhatsApp gastou o limite da página');
  END LOOP;
  PERFORM pg_temp.confere((SELECT p.error FROM pg_temp.pagina('11933334362', 23) p) = 'limite_do_numero',
    'A4: a página não contou os horários da Sofia');
  PERFORM pg_temp.confere((SELECT NOT coalesce(human_requested, false) FROM public.whatsapp_conversations
    WHERE id = pg_temp.id('conversa')), 'A4: a conversa foi para a equipe antes da hora');
  SELECT * INTO r FROM pg_temp.sofia(pg_temp.id('sem'), 23) AS (ok boolean, erro text, reserva_id uuid);
  PERFORM pg_temp.confere(NOT r.ok AND r.erro = 'limite_do_numero', 'A4: a Sofia passou do teto');
  PERFORM pg_temp.confere((SELECT human_requested AND aviso_para_equipe LIKE 'Quer marcar mais%' FROM public.whatsapp_conversations
    WHERE id = pg_temp.id('conversa')), 'A4: a equipe não recebeu a conversa');
  -- a ficha com conta já tem 3 horários na conta
  SELECT * INTO r FROM pg_temp.sofia(pg_temp.id('com'), 24) AS (ok boolean, erro text, reserva_id uuid);
  PERFORM pg_temp.confere(r.ok AND NOT EXISTS (SELECT 1 FROM private.brizu_reserva_sem_login WHERE appointment_id = r.reserva_id),
    'A4: a ficha com conta entrou no teto: ' || coalesce(r.erro, 'registrada'));
END $$;

-- A4b: a reserva pelo conector do WhatsApp, o outro caminho. Sem ficha (número novo) e com ficha sem conta: marca de verdade e
-- entra na conta do número. Este INSERT parava com "appointment_id is ambiguous", erro que só aparece executando
CREATE FUNCTION pg_temp.conector(_fone text, _n integer, OUT ok boolean, OUT appointment_id uuid, OUT error text)
LANGUAGE plpgsql AS $f$
DECLARE v_conv uuid;
BEGIN
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (pg_temp.id('loja'), '55' || _fone)
  ON CONFLICT (shop_id, phone) DO UPDATE SET phone = EXCLUDED.phone RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, external_id, body)
  VALUES (v_conv, pg_temp.id('loja'), 'inbound', 'prova-3436-' || gen_random_uuid(), 'pode marcar');
  SELECT r.ok, r.appointment_id, r.error INTO ok, appointment_id, error FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.hora(_n), pg_temp.hora(_n) + interval '30 minutes',
    'Quem Escreve', _fone, v_conv::text) r;
END $f$;
DO $$
DECLARE r record; v_ficha integer;
BEGIN
  SELECT count(*) INTO v_ficha FROM public.clients WHERE shop_id = pg_temp.id('loja') AND phone = '11933334390';
  PERFORM pg_temp.confere(v_ficha = 0, 'A4b: o número devia ser novo');
  SELECT * INTO r FROM pg_temp.conector('11933334390', 40);
  PERFORM pg_temp.confere(r.ok AND EXISTS (SELECT 1 FROM private.brizu_reserva_sem_login WHERE appointment_id = r.appointment_id),
    'A4b: sem ficha, não marcou ou não contou: ' || coalesce(r.error, 'ok'));
  SELECT * INTO r FROM pg_temp.conector('11933334390', 41);
  PERFORM pg_temp.confere(r.ok AND (SELECT count(*) = 1 FROM public.clients WHERE shop_id = pg_temp.id('loja') AND phone = '11933334390')
    AND EXISTS (SELECT 1 FROM private.brizu_reserva_sem_login WHERE appointment_id = r.appointment_id),
    'A4b: com ficha sem conta, não marcou ou não contou: ' || coalesce(r.error, 'ok'));
END $$;

-- roda _sql com a sessão de _uid; devolve o texto do resultado ou a recusa. No fim volta ao servidor
CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.bloquear(_uid uuid, _ficha uuid, _motivo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_bloquear_ficha(%L, %L)::text', _ficha, _motivo))
$f$;
CREATE FUNCTION pg_temp.ver(_uid uuid, _ficha uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_bloqueio_da_ficha(%L)::text', _ficha))::jsonb
$f$;
CREATE FUNCTION pg_temp.bloqueadas() RETURNS bigint LANGUAGE sql AS $f$ SELECT count(*) FROM private.brizu_bloqueio_da_ficha $f$;

-- B1: 'dona' é quem abriu o estabelecimento; 'owner' é a sócia
DO $$
DECLARE
  v_ficha constant uuid := pg_temp.id('sem'); v_papel text; v_ve text; v_uid uuid; j jsonb; e text;
BEGIN
  FOR v_papel, v_ve IN VALUES
    ('dona', 'tudo'), ('owner', 'tudo'), ('admin', 'tudo'), ('manager', 'tudo'), ('reception', 'so_a_situacao'),
    ('professional', 'nada'), ('cliente', 'nada'), ('estranho', 'nada') LOOP
    v_uid := CASE v_papel WHEN 'dona' THEN pg_temp.id('dona') WHEN 'cliente' THEN pg_temp.id('conta') ELSE gen_random_uuid() END;
    IF v_papel NOT IN ('dona', 'cliente') THEN
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, email) VALUES (v_uid, '3436-' || v_papel || '-' || v_uid || '@teste.invalid');
      IF v_papel <> 'estranho' THEN
        INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), v_uid, v_papel::public.member_role);
      END IF;
      SET LOCAL session_replication_role = origin;
    END IF;

    -- com o número livre: só a gerência bloqueia
    e := pg_temp.bloquear(v_uid, v_ficha, 'faltas');
    PERFORM pg_temp.confere(CASE WHEN v_ve = 'tudo' THEN pg_temp.bloqueadas() = 1 AND e::jsonb ->> 'motivo' = 'faltas'
                                 ELSE pg_temp.bloqueadas() = 0 AND e = 'sem_permissao_na_loja' END,
      format('B1: %s ao bloquear: %s', v_papel, e));

    -- com o número bloqueado pela dona: o que cada um vê e se desbloqueia
    PERFORM pg_temp.bloquear(pg_temp.id('dona'), v_ficha, 'conduta');
    j := pg_temp.ver(v_uid, v_ficha);
    PERFORM pg_temp.confere(CASE v_ve
        WHEN 'tudo' THEN j ->> 'motivo' = 'conduta' AND j ? 'vale_ate' AND (j ->> 'pode_mudar')::boolean
        WHEN 'so_a_situacao' THEN j = '{"bloqueado": true, "pode_mudar": false}'::jsonb
        ELSE j IS NULL END, format('B1: %s vê %s', v_papel, coalesce(j::text, 'nada')));
    e := pg_temp.bloquear(v_uid, v_ficha, NULL);
    PERFORM pg_temp.confere(pg_temp.bloqueadas() = CASE WHEN v_ve = 'tudo' THEN 0 ELSE 1 END,
      format('B1: %s ao desbloquear: %s', v_papel, e));
    PERFORM pg_temp.bloquear(pg_temp.id('dona'), v_ficha, NULL);
  END LOOP;

  -- motivo fora da lista não entra, e ficha que não existe responde como a de outro estabelecimento
  BEGIN
    PERFORM pg_temp.bloquear(pg_temp.id('dona'), v_ficha, 'tem uma doença');
    RAISE EXCEPTION 'FALHOU: B1: motivo livre foi aceito';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.confere(pg_temp.bloquear(pg_temp.id('dona'), gen_random_uuid(), 'faltas') = 'sem_permissao_na_loja',
    'B1: ficha que não existe foi revelada');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_bloquear_ficha(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_bloqueio_da_ficha(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_numero_bloqueado(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_numero_bloqueado(uuid,text)', 'EXECUTE')
    AND NOT has_table_privilege('authenticated', 'private.brizu_bloqueio_da_ficha', 'SELECT'),
    'B1: permissão aberta demais');
END $$;

-- B2
DO $$
DECLARE r record; v_ficha uuid; v_horario uuid; v_dona constant uuid := pg_temp.id('dona'); e text;
  v_customer constant text := format('SELECT coalesce(b.error, ''ok'') FROM public.book_appointment_customer(%L, %L, %L, %L, %L, %L) b',
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('com'), pg_temp.hora(18), pg_temp.hora(19));
BEGIN
  SELECT * INTO r FROM pg_temp.pagina('11933334381', 17);
  PERFORM pg_temp.confere(r.ok, 'B2: a reserva antes do bloqueio não entrou: ' || coalesce(r.error, ''));
  v_ficha := r.client_id;
  v_horario := r.appointment_id;
  PERFORM pg_temp.bloquear(v_dona, v_ficha, 'reservas_falsas');
  PERFORM pg_temp.confere((SELECT p.error FROM pg_temp.pagina('11933334381', 18) p) = 'numero_bloqueado', 'B2: a página deixou marcar');
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334389', 25) p), 'B2: o bloqueio de um número pegou outro');
  PERFORM pg_temp.confere((SELECT a.status IN ('pending', 'confirmed') FROM public.appointments a WHERE a.id = v_horario),
    'B2: o horário já marcado mudou');
  PERFORM pg_temp.confere(NOT private.brizu_numero_bloqueado(pg_temp.id('outra'), '11933334381'), 'B2: valeu em outro estabelecimento');
  PERFORM pg_temp.confere(public.brizu_numero_bloqueado(pg_temp.id('loja'), '5511933334381'), 'B2: o servidor não reconheceu o número do WhatsApp');

  -- a pessoa com conta: pelo app, pela página com outro telefone e pela Sofia
  PERFORM pg_temp.bloquear(v_dona, pg_temp.id('com'), 'faltas');
  PERFORM pg_temp.confere(pg_temp.como(pg_temp.id('conta'), v_customer) = 'numero_bloqueado', 'B2: a conta marcou');
  SELECT * INTO r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.hora(18), pg_temp.hora(19),
    'Quem Reservou', '11933334382', NULL, NULL, NULL, pg_temp.id('conta'));
  PERFORM pg_temp.confere(r.error = 'numero_bloqueado', 'B2: a conta marcou digitando outro telefone: ' || coalesce(r.error, 'ok'));
  SELECT * INTO r FROM pg_temp.sofia(pg_temp.id('com'), 18) AS (ok boolean, erro text, reserva_id uuid);
  PERFORM pg_temp.confere(r.erro = 'numero_bloqueado', 'B2: a Sofia marcou: ' || coalesce(r.erro, 'ok'));

  PERFORM pg_temp.bloquear(v_dona, v_ficha, NULL);
  PERFORM pg_temp.bloquear(v_dona, pg_temp.id('com'), NULL);
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334381', 26) p), 'B2: desbloqueado, a página ainda recusa');
  e := pg_temp.como(pg_temp.id('conta'), v_customer);
  PERFORM pg_temp.confere(e = 'ok', 'B2: desbloqueada, a conta ainda não marca: ' || e);
END $$;

-- B3: a conversa já estava chamando a equipe
DO $$
DECLARE c record; v_avisos bigint; v_lidas integer;
BEGIN
  UPDATE public.whatsapp_conversations SET human_requested = true, human_requested_at = now() WHERE id = pg_temp.id('conversa');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = pg_temp.id('conversa');
  PERFORM pg_temp.confere(c.human_requested, 'B3: a prova precisa de um chamado aberto');
  UPDATE public.whatsapp_conversations SET ai_paused_until = now() + interval '2 hours' WHERE id = c.id;
  v_lidas := c.unread_count;
  SELECT count(*) INTO v_avisos FROM public.platform_notifications;
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), pg_temp.id('sem'), 'conduta');
  PERFORM pg_temp.confere((SELECT NOT human_requested AND ai_paused_until IS NULL FROM public.whatsapp_conversations WHERE id = c.id),
    'B3: o chamado aberto continuou tocando, ou a Sofia continuou parada');

  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (c.id, c.shop_id, 'inbound', 'quero falar com um atendente', clock_timestamp());
  UPDATE public.whatsapp_conversations SET human_requested = true, human_requested_at = now() WHERE id = c.id;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = c.id;
  PERFORM pg_temp.confere(NOT c.human_requested AND c.human_requested_at IS NULL, 'B3: a mensagem do bloqueado virou chamado');
  PERFORM pg_temp.confere(c.ai_paused_until IS NULL, 'B3: a Sofia ficaria parada depois de desbloquear');
  PERFORM pg_temp.confere(c.unread_count = v_lidas + 1, 'B3: a mensagem não chegou à equipe');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_notifications) = v_avisos, 'B3: gravou aviso no sino');

  PERFORM pg_temp.bloquear(pg_temp.id('dona'), pg_temp.id('sem'), NULL);
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (c.id, c.shop_id, 'inbound', 'quero falar com um atendente', clock_timestamp());
  PERFORM pg_temp.confere((SELECT human_requested FROM public.whatsapp_conversations WHERE id = c.id), 'B3: desbloqueado, o pedido não chamou a equipe');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_notifications) = v_avisos + 1, 'B3: desbloqueado, faltou o aviso');

  -- alguém da equipe assumiu e o cliente pediu atendente de novo: o chamado para, a pausa de quem assumiu fica
  UPDATE public.whatsapp_conversations
     SET assigned_to = pg_temp.id('dona'), human_requested = true, ai_paused_until = now() + interval '2 hours' WHERE id = c.id;
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), pg_temp.id('sem'), 'conduta');
  PERFORM pg_temp.confere((SELECT NOT human_requested AND assigned_to = pg_temp.id('dona') AND ai_paused_until = now() + interval '2 hours'
      FROM public.whatsapp_conversations WHERE id = c.id), 'B3: bloquear tirou a pausa da conversa que a equipe assumiu');
  UPDATE public.whatsapp_conversations SET assigned_to = NULL, ai_paused_until = NULL WHERE id = c.id;
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), pg_temp.id('sem'), NULL);
END $$;

-- B4
DO $$
DECLARE v_loja constant uuid := pg_temp.id('loja'); v_ficha constant uuid := pg_temp.id('sem');
BEGIN
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), v_ficha, 'outro');
  PERFORM pg_temp.confere((SELECT vale_ate = now() + interval '6 months' FROM private.brizu_bloqueio_da_ficha WHERE client_id = v_ficha),
    'B4: a validade não é de 6 meses');
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET phone = '11933334383' WHERE id = v_ficha;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(private.brizu_numero_bloqueado(v_loja, '11933334383'), 'B4: trocar o telefone soltou o bloqueio');
  PERFORM pg_temp.confere(NOT private.brizu_numero_bloqueado(v_loja, '11933334362'), 'B4: o número antigo ficou preso');

  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(pg_temp.bloqueadas() = 1, 'B4: descartou um bloqueio que ainda vale');
  UPDATE private.brizu_bloqueio_da_ficha SET vale_ate = now() - interval '1 second' WHERE client_id = v_ficha;
  PERFORM pg_temp.confere(NOT private.brizu_numero_bloqueado(v_loja, '11933334383'), 'B4: bloqueio vencido ainda vale');
  PERFORM pg_temp.confere(NOT (pg_temp.ver(pg_temp.id('dona'), v_ficha) ->> 'bloqueado')::boolean, 'B4: a tela mostra bloqueio vencido');
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(pg_temp.bloqueadas() = 0, 'B4: o vencido não foi descartado');
END $$;

-- B5
DO $$
DECLARE v_conta constant uuid := pg_temp.id('conta'); v_ficha constant uuid := pg_temp.id('com'); j jsonb;
BEGIN
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), v_ficha, 'conduta');
  j := jsonb_path_query_first(public.exportar_dados_do_titular(v_conta, NULL, NULL),
    '$.arquivo.fichas[*] ? (@.ficha_id == $f)', jsonb_build_object('f', v_ficha));
  PERFORM pg_temp.confere(j #>> '{bloqueio_para_marcar,motivo}' = 'conduta', 'B5: a cópia do titular não traz o bloqueio');
  PERFORM public.lgpd_pedir_exclusao_na_loja(v_conta, v_ficha, NULL);
  j := public.lgpd_anonimizar_ficha(pg_temp.id('dona'),
    (SELECT id FROM public.lgpd_pedidos_titular WHERE client_id = v_ficha AND status = 'aberto'));
  PERFORM pg_temp.confere(j ->> 'situacao' = 'anonimizado', 'B5: anonimizar: ' || j::text);
  PERFORM pg_temp.confere(pg_temp.bloqueadas() = 0, 'B5: a anonimização deixou o bloqueio');
END $$;

-- B6
DO $$
BEGIN
  IF to_regclass('private.brizu_conta_guardada') IS NULL THEN
    RAISE WARNING 'B6 NÃO RODOU: falta a 20261124003378 neste banco';
    RETURN;
  END IF;
  PERFORM pg_temp.bloquear(pg_temp.id('dona'), pg_temp.id('sem'), 'faltas');
  EXECUTE 'INSERT INTO private.brizu_conta_guardada (user_id, telefone) VALUES ($1, $2)' USING pg_temp.id('dona'), '5511933334399';
  PERFORM pg_temp.confere(pg_temp.bloqueadas() = 1, 'B6: a conta nova de um número soltou o bloqueio de outro');
  EXECUTE 'UPDATE private.brizu_conta_guardada SET telefone = $1, guardada_em = now()' USING '5511933334383';
  PERFORM pg_temp.confere(pg_temp.bloqueadas() = 0, 'B6: o número que abriu conta nova herdou o bloqueio');
END $$;

-- C. _n reservas da página (ou do WhatsApp) feitas há _ha
CREATE FUNCTION pg_temp.marcar(_n integer, _pagina boolean DEFAULT true, _ha interval DEFAULT '0') RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE v_base integer;
BEGIN
  SELECT 100 + count(*) INTO v_base FROM public.appointments WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = replica;
  WITH novos AS (
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
    SELECT pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('sem'), pg_temp.hora(0) + make_interval(days => v_base + g),
           pg_temp.hora(1) + make_interval(days => v_base + g), 'confirmed', 50, now() - _ha
      FROM generate_series(1, _n) g RETURNING id)
  INSERT INTO private.brizu_reserva_sem_login (appointment_id, pela_pagina) SELECT id, _pagina FROM novos;
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.avisou() RETURNS boolean LANGUAGE sql AS $f$ SELECT private.brizu_muita_reserva(pg_temp.id('loja')) IS NOT NULL $f$;

DO $$
DECLARE v_papel text; v_ve text; v_uid uuid; v_viu text; v_sofia constant text := 'sofia.sem_audios,sofia.sem_contatos_novos,sofia.teto_do_mes'; v_ex uuid; v_outra constant uuid := gen_random_uuid();
BEGIN
  DELETE FROM private.brizu_reserva_sem_login;
  PERFORM pg_temp.marcar(9);
  PERFORM pg_temp.marcar(5, false);
  PERFORM pg_temp.confere(NOT pg_temp.avisou(), 'C: avisou antes da décima, ou contou as do WhatsApp');
  PERFORM pg_temp.marcar(1);
  PERFORM pg_temp.confere(pg_temp.avisou(), 'C: a décima reserva da hora não avisou');

  -- quem marca espalhado no dia não é pico; o pico continua no sino por 24 horas
  DELETE FROM private.brizu_reserva_sem_login;
  PERFORM pg_temp.marcar(9, true, '61 minutes');
  PERFORM pg_temp.marcar(9);
  PERFORM pg_temp.confere(NOT pg_temp.avisou(), 'C: somou reservas com mais de uma hora entre elas');
  DELETE FROM private.brizu_reserva_sem_login;
  PERFORM pg_temp.marcar(10, true, '23 hours');
  PERFORM pg_temp.confere(pg_temp.avisou(), 'C: o pico de 23 horas atrás devia continuar no sino');
  UPDATE public.appointments SET created_at = now() - interval '24 hours 1 minute' WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.confere(NOT pg_temp.avisou(), 'C: o pico de mais de um dia ficou no sino');

  -- estabelecimento movimentado: 8 no dia mais cheio pedem 16; dia de mais de 31 atrás não conta
  DELETE FROM private.brizu_reserva_sem_login;
  PERFORM pg_temp.marcar(8, true, '5 days');
  PERFORM pg_temp.marcar(7, true, '7 days');
  PERFORM pg_temp.marcar(20, true, '33 days');
  PERFORM pg_temp.marcar(15);
  PERFORM pg_temp.confere(NOT pg_temp.avisou(), 'C: avisou abaixo do dobro do dia mais cheio');
  PERFORM pg_temp.marcar(1);
  PERFORM pg_temp.confere(pg_temp.avisou(), 'C: no dobro do dia mais cheio não avisou');

  INSERT INTO public.platform_notifications (kind, title, source_shop_id)
  VALUES ('sofia.teto_do_mes', 'Limite', pg_temp.id('loja')), ('sofia.sem_contatos_novos', 'Novos', pg_temp.id('loja')),
         ('sofia.sem_audios', 'Áudios', pg_temp.id('loja')), ('sofia.gasto_acelerado', 'Só da plataforma', pg_temp.id('loja')), ('whatsapp.human_handoff', 'Outro tipo', pg_temp.id('loja'));
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_outra, '3436-outra-' || v_outra || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug, ramos) VALUES (v_outra, 'Outra 3436', 'outra-3436-' || v_outra, ARRAY['barbearia']);
  SET LOCAL session_replication_role = origin;
  FOR v_papel, v_ve IN VALUES
    ('dona', 'reserva.muitas_sem_conta,' || v_sofia), ('owner', 'reserva.muitas_sem_conta,' || v_sofia),
    ('admin', 'reserva.muitas_sem_conta,' || v_sofia), ('manager', 'reserva.muitas_sem_conta,' || v_sofia),
    ('reception', v_sofia), ('professional', NULL), ('cliente', NULL), ('estranho', NULL), ('dona_de_outro', NULL), ('ex_membro', NULL) LOOP
    v_uid := CASE v_papel WHEN 'dona' THEN pg_temp.id('dona') WHEN 'cliente' THEN pg_temp.id('conta') WHEN 'estranho' THEN gen_random_uuid()
             WHEN 'dona_de_outro' THEN v_outra WHEN 'ex_membro' THEN v_ex
             ELSE (SELECT m.user_id FROM public.shop_members m WHERE m.shop_id = pg_temp.id('loja')
                      AND m.role::text = v_papel AND m.user_id <> pg_temp.id('dona')) END;
    PERFORM pg_temp.confere(v_uid IS NOT NULL, 'C: a prova ficou sem ' || v_papel);
    -- a última: a gerente que acabou de ver os dois avisos sai da equipe
    IF v_papel = 'manager' THEN
      v_ex := v_uid;
    ELSIF v_papel = 'ex_membro' THEN
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = v_ex;
      SET LOCAL session_replication_role = origin;
    END IF;
    v_viu := pg_temp.como(v_uid, format('SELECT string_agg(tipo, '','' ORDER BY tipo) FROM public.brizu_avisos_do_sino(%L)', pg_temp.id('loja')));
    PERFORM pg_temp.confere(v_viu IS NOT DISTINCT FROM v_ve, format('C: %s recebeu %s', v_papel, coalesce(v_viu, 'nada')));
  END LOOP;
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_avisos_do_sino(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_numero_bloqueado(uuid, text)', 'EXECUTE'), 'C: aberta a visitante');
END $$;

-- C, os limites: 60 minutos exatos ainda somam; o dia mais cheio é contado no relógio do estabelecimento
DO $$
DECLARE v_virada timestamptz;
BEGIN
  DELETE FROM private.brizu_reserva_sem_login;
  PERFORM pg_temp.marcar(5, true, '60 minutes');
  PERFORM pg_temp.marcar(5);
  PERFORM pg_temp.confere(pg_temp.avisou(), 'C: 60 minutos exatos ficaram fora da hora');

  -- 4 às 23h30 e 4 às 0h30 de Manaus: dias diferentes lá, o mesmo dia em Brasília. Contadas juntas, o mínimo seria 16
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = 'America/Manaus' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  DELETE FROM private.brizu_reserva_sem_login;
  v_virada := (date_trunc('day', now() AT TIME ZONE 'America/Manaus') - interval '5 days') AT TIME ZONE 'America/Manaus';
  PERFORM pg_temp.marcar(4, true, now() - (v_virada - interval '30 minutes'));
  PERFORM pg_temp.marcar(4, true, now() - (v_virada + interval '30 minutes'));
  PERFORM pg_temp.marcar(10);
  PERFORM pg_temp.confere(pg_temp.avisou(), 'C: juntou dois dias do relógio do estabelecimento');
END $$;

ROLLBACK;
