-- Prova da 20261124003591: falta repetida, cancelar todos deste telefone, marcar de novo e registro.
--   P  nove papéis, um a um, em cada função; conexão nova responde falso, nunca nulo;
--   A1 desligada não barra; N-1 passa e N não; a frase é a do bloqueio; outro estabelecimento não conta;
--   A2 falta desfeita e falta de mais de 6 meses não contam; liberar recomeça a conta;
--   A3 com cobrança on-line a página deixa marcar, e segura o horário para o pagamento;
--   A4 a conta do cliente, a Sofia e o WhatsApp recusam; a equipe continua marcando;
--   A5 quem entrou na conta responde pela própria ficha, não pelo telefone que digitou;
--   B1 cancela só o que foi mostrado; pago e em cobrança ficam; um aviso só, ou nenhum;
--   B2 marcar de novo: vaga livre volta, vaga ocupada é dita, sessão de pacote volta a ser usada, duas vezes não dobra;
--   B3 plano vencido cancela; suspenso não;
--   C  registro, cópia do titular, anonimização e descarte.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- tem de ser a primeira prova: depois do primeiro set_config a configuração existe, vazia
DO $$
DECLARE v_sql text; v_x constant uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  PERFORM pg_temp.confere(private.brizu_faltou_demais(v_x, '11933334362') IS FALSE
    AND private.brizu_faltou_demais(NULL, NULL, NULL) IS FALSE
    AND private.brizu_faltas_recentes(NULL, NULL, NULL) = 0
    AND private.brizu_cobranca_da_reserva(v_x, 50) = 0
    AND private.brizu_cobranca_da_reserva(NULL, NULL) = 0, 'conexão nova: não respondeu falso');
  PERFORM pg_temp.confere(public.brizu_regra_de_faltas(v_x) IS NULL AND public.brizu_marcacao_da_ficha(v_x) IS NULL,
    'conexão nova: leu a regra ou a ficha');
  FOREACH v_sql IN ARRAY ARRAY[
    format('SELECT public.brizu_mudar_regra_de_faltas(%L, true, 2)', v_x), format('SELECT public.brizu_liberar_faltas(%L)', v_x),
    format('SELECT public.brizu_cancelar_do_numero(%L, ARRAY[]::uuid[], false)', v_x),
    format('SELECT public.brizu_marcar_de_novo(%L, %L)', v_x, v_x)] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('estranho'), ('ex'),
  ('dona'), ('conta'), ('loja'), ('outra'), ('prof'), ('serv'), ('com'), ('sem'), ('vizinha'), ('conversa'), ('sp'), ('cp'),
  ('mae'), ('filha');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- a partir das 9h de daqui a 5 dias, no relógio da loja; cada _n é um horário
CREATE FUNCTION pg_temp.hora(_n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $f$
  SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 9 hours'
          + make_interval(mins => 30 * _n)) AT TIME ZONE 'America/Sao_Paulo'
$f$;
CREATE FUNCTION pg_temp.pagina(_fone text, _n integer, _conta uuid DEFAULT NULL,
  OUT ok boolean, OUT appointment_id uuid, OUT client_id uuid, OUT error text)
LANGUAGE sql AS $f$
  SELECT * FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.hora(_n), pg_temp.hora(_n) + interval '30 minutes',
    'Quem Reservou', _fone, NULL, NULL, NULL, _conta)
$f$;
-- horário pronto, sem passar pelas portas
CREATE FUNCTION pg_temp.horario(_ficha text, _quando timestamptz, _status text, _loja text DEFAULT 'loja') RETURNS uuid
LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id(_loja), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id(_ficha), _quando, _quando + interval '30 minutes',
          _status::public.appointment_status, 50) RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
-- roda _sql com a sessão de _uid; devolve o texto do resultado ou a recusa. No fim volta ao servidor
CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  -- como a API entra: com o dono do banco na sessão, a trava do plano não vale (dz23_can_write)
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.regra(_ligada boolean, _limite integer) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_mudar_regra_de_faltas(%L, %L, %s)::text',
    pg_temp.id('loja'), _ligada, _limite))
$f$;
CREATE FUNCTION pg_temp.ficha(_nome text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_marcacao_da_ficha(%L)::text', pg_temp.id(_nome)))::jsonb
$f$;
CREATE FUNCTION pg_temp.cancelar(_nome text, _horarios uuid[], _avisar boolean DEFAULT false, _motivo text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_cancelar_do_numero(%L, %L, %L, %L)::text',
    pg_temp.id(_nome), _horarios, _avisar, _motivo))::jsonb
$f$;
CREATE FUNCTION pg_temp.de_novo(_nome text, _lote text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_marcar_de_novo(%L, %L)::text', pg_temp.id(_nome), _lote))::jsonb
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3467-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'conta', 'owner', 'admin', 'manager', 'reception', 'professional', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, marketplace_visible, city, ramos)
  SELECT pg_temp.id(l), pg_temp.id('dona'), 'Teste 3467', 'teste-3467-' || pg_temp.id(l), 'America/Sao_Paulo',
         now() + interval '20 days', true, true, 'Prova', ARRAY['barbearia'] FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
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
         (pg_temp.id('sem'), pg_temp.id('loja'), 'Sem Conta', '11933334362', NULL),
         (pg_temp.id('vizinha'), pg_temp.id('outra'), 'Mesma Pessoa', '11933334362', NULL);
  INSERT INTO public.whatsapp_conversations (id, shop_id, phone) VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), '5511933334362');
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- P. 'dona' abriu o estabelecimento, 'owner' é a sócia, 'ex' já não é da equipe, 'conta' é a cliente
DO $$
DECLARE v_papel text; v_ve text; u uuid; j jsonb; e text; v_loja constant uuid := pg_temp.id('loja'); v_ficha constant uuid := pg_temp.id('sem');
  v_h uuid; v_n bigint;
BEGIN
  v_h := pg_temp.horario('sem', pg_temp.hora(0), 'confirmed');
  FOR v_papel, v_ve IN VALUES ('dona', 'tudo'), ('owner', 'tudo'), ('admin', 'gerencia'), ('manager', 'gerencia'),
    ('reception', 'so_faltas'), ('professional', 'nada'), ('conta', 'nada'), ('estranho', 'nada'), ('ex', 'nada') LOOP
    u := pg_temp.id(v_papel);
    e := pg_temp.como(u, format('SELECT public.brizu_mudar_regra_de_faltas(%L, false, 3)::text', v_loja));
    PERFORM pg_temp.confere(CASE WHEN v_ve = 'tudo' THEN e::jsonb @> '{"ligada": false, "limite": 3, "pode_mudar": true}'
                                 ELSE e = 'sem_permissao_na_loja' END, format('P: %s ao mudar a regra: %s', v_papel, e));
    j := pg_temp.como(u, format('SELECT public.brizu_regra_de_faltas(%L)::text', v_loja))::jsonb;
    PERFORM pg_temp.confere(CASE WHEN v_ve IN ('tudo', 'gerencia') THEN (j ->> 'pode_mudar')::boolean = (v_ve = 'tudo')
                                 ELSE j IS NULL END, format('P: %s leu a regra: %s', v_papel, j));
    j := pg_temp.como(u, format('SELECT public.brizu_marcacao_da_ficha(%L)::text', v_ficha))::jsonb;
    PERFORM pg_temp.confere(CASE v_ve
        WHEN 'so_faltas' THEN j = '{"faltas": 0, "barrada": false, "pode_mudar": false}'::jsonb
        WHEN 'nada' THEN j IS NULL
        ELSE jsonb_array_length(j -> 'horarios') = 1 AND j ? 'volta' AND j ? 'registro' END, format('P: %s viu a ficha: %s', v_papel, j));

    SELECT count(*) INTO v_n FROM private.brizu_registro_da_ficha;
    e := pg_temp.como(u, format('SELECT public.brizu_liberar_faltas(%L)::text', v_ficha));
    PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_registro_da_ficha) - v_n
        = CASE WHEN v_ve IN ('tudo', 'gerencia') THEN 1 ELSE 0 END, format('P: %s ao liberar: %s', v_papel, e));
    -- lista errada: quem pode chega à conferência da lista, quem não pode para na permissão
    e := pg_temp.como(u, format('SELECT public.brizu_cancelar_do_numero(%L, ARRAY[]::uuid[], false)::text', v_ficha));
    PERFORM pg_temp.confere(CASE WHEN v_ve IN ('tudo', 'gerencia') THEN e::jsonb ->> 'code' = 'lista_mudou'
                                 ELSE e = 'sem_permissao_na_loja' END, format('P: %s ao cancelar: %s', v_papel, e));
    e := pg_temp.como(u, format('SELECT public.brizu_marcar_de_novo(%L, %L)::text', v_ficha, gen_random_uuid()));
    PERFORM pg_temp.confere(CASE WHEN v_ve IN ('tudo', 'gerencia') THEN (e::jsonb ->> 'marcados')::int = 0
                                 ELSE e = 'sem_permissao_na_loja' END, format('P: %s ao marcar de novo: %s', v_papel, e));
  END LOOP;
  PERFORM pg_temp.confere((SELECT status = 'confirmed' FROM public.appointments WHERE id = v_h), 'P: o horário foi cancelado');
  DELETE FROM private.brizu_registro_da_ficha;
  DELETE FROM private.brizu_regra_de_faltas;
  DELETE FROM public.appointments WHERE id = v_h;

  -- a administração de um estabelecimento não alcança a ficha de outro, e a resposta não diz se ela existe
  PERFORM pg_temp.confere(pg_temp.como(pg_temp.id('manager'), format('SELECT public.brizu_liberar_faltas(%L)::text', f)) = 'sem_permissao_na_loja',
    'P: ficha de outro estabelecimento') FROM unnest(ARRAY[pg_temp.id('vizinha'), gen_random_uuid()]) f;
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.proname IN ('brizu_regra_de_faltas', 'brizu_mudar_regra_de_faltas', 'brizu_marcacao_da_ficha',
        'brizu_liberar_faltas', 'brizu_cancelar_do_numero', 'brizu_marcar_de_novo')
      AND has_function_privilege('anon', p.oid, 'EXECUTE')), 'P: aberta a visitante');
  PERFORM pg_temp.confere(NOT has_table_privilege(r, 'private.' || t, 'SELECT'), format('P: %s lê %s', r, t))
    FROM unnest(ARRAY['anon', 'authenticated']) r,
         unnest(ARRAY['brizu_registro_da_ficha', 'brizu_regra_de_faltas', 'brizu_cancelados_juntos']) t;
END $$;

-- A1 e A2
DO $$
DECLARE v_falta uuid; v_velha uuid; r record; j jsonb;
BEGIN
  v_falta := pg_temp.horario('sem', now() - interval '10 days', 'no_show');
  PERFORM pg_temp.horario('sem', now() - interval '20 days', 'no_show');
  PERFORM pg_temp.horario('vizinha', now() - interval '3 days', 'no_show', 'outra');
  j := pg_temp.ficha('sem');
  PERFORM pg_temp.confere((j ->> 'faltas')::int = 2 AND NOT (j ->> 'barrada')::boolean, 'A1: sem regra, a ficha disse ' || j::text);
  PERFORM pg_temp.confere(jsonb_array_length(j -> 'faltou_em') = 2, 'A1: a gestão não vê de quando são as faltas: ' || j::text);
  SELECT * INTO r FROM pg_temp.pagina('11933334362', 0);
  PERFORM pg_temp.confere(r.ok, 'A1: a regra desligada barrou: ' || coalesce(r.error, ''));
  UPDATE public.appointments SET status = 'canceled' WHERE id = r.appointment_id;

  PERFORM pg_temp.regra(true, 3);
  SELECT * INTO r FROM pg_temp.pagina('11933334362', 0);
  PERFORM pg_temp.confere(r.ok, 'A1: N-1 faltas (ou a de outro estabelecimento) barrou: ' || coalesce(r.error, ''));
  UPDATE public.appointments SET status = 'canceled' WHERE id = r.appointment_id;

  PERFORM pg_temp.regra(true, 2);
  SELECT * INTO r FROM pg_temp.pagina('11933334362', 0);
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'numero_bloqueado' AND r.client_id IS NULL,
    'A1: com N faltas a página devolveu ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.confere((pg_temp.ficha('sem') ->> 'barrada')::boolean, 'A1: a ficha não diz que está barrada');
  PERFORM pg_temp.confere((SELECT p.ok FROM pg_temp.pagina('11933334369', 0) p), 'A1: as faltas de um número barraram outro');

  -- a falta desfeita volta o horário para a situação de antes
  UPDATE public.appointments SET status = 'confirmed' WHERE id = v_falta;
  PERFORM pg_temp.confere(NOT private.brizu_faltou_demais(pg_temp.id('loja'), '11933334362'), 'A2: a falta desfeita ainda conta');
  PERFORM pg_temp.horario('sem', now() - interval '6 months 1 day', 'no_show');
  PERFORM pg_temp.confere(NOT private.brizu_faltou_demais(pg_temp.id('loja'), '11933334362'), 'A2: falta de mais de 6 meses conta');
  v_velha := pg_temp.horario('sem', now() - interval '6 months' + interval '1 day', 'no_show');
  PERFORM pg_temp.confere(private.brizu_faltou_demais(pg_temp.id('loja'), '11933334362'), 'A2: falta dentro dos 6 meses não conta');

  j := pg_temp.como(pg_temp.id('manager'), format('SELECT public.brizu_liberar_faltas(%L)::text', pg_temp.id('sem')))::jsonb;
  PERFORM pg_temp.confere((j ->> 'faltas')::int = 0 AND j #>> '{registro,0,acao}' = 'liberou_faltas', 'A2: liberar devolveu ' || j::text);
  PERFORM pg_temp.confere(NOT private.brizu_faltou_demais(pg_temp.id('loja'), '11933334362'), 'A2: liberada, ainda barrada');
  -- a conta recomeça: duas faltas depois da liberação barram de novo
  UPDATE private.brizu_registro_da_ficha SET feito_em = now() - interval '2 days';
  PERFORM pg_temp.horario('sem', now() - interval '1 day', 'no_show');
  PERFORM pg_temp.horario('sem', now() - interval '1 hour', 'no_show');
  PERFORM pg_temp.confere(private.brizu_faltas_recentes(pg_temp.id('loja'), '11933334362') = 2, 'A2: a conta não recomeçou da liberação');
  -- falta em horário que o atraso do profissional mudou não é da pessoa (20261124003564)
  v_falta := pg_temp.horario('sem', now() - interval '30 minutes', 'no_show');
  PERFORM pg_temp.confere(private.brizu_faltas_recentes(pg_temp.id('loja'), '11933334362') = 3, 'A2: contraprova, a falta nova não contou');
  INSERT INTO private.brizu_atrasos_do_horario (appointment_id, inicio_original) VALUES (v_falta, now() - interval '1 hour');
  PERFORM pg_temp.confere(private.brizu_faltas_recentes(pg_temp.id('loja'), '11933334362') = 2, 'A2: falta do atraso do profissional contou');
END $$;

-- A3 a A5: a ficha 'sem' está barrada
DO $$
DECLARE r record; e text; v_msg uuid; v_conv uuid := pg_temp.id('conversa');
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.tenant_payment_accounts (shop_id, stripe_connected_account_id, stripe_status, card_enabled, pix_enabled,
                                              policy_type, deposit_type, deposit_value)
  VALUES (pg_temp.id('loja'), 'acct_prova_3467', 'ACTIVE', true, true, 'DEPOSIT', 'PERCENTAGE', 20);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(private.brizu_cobranca_da_reserva(pg_temp.id('loja'), 50) = 1000
    AND private.brizu_cobranca_da_reserva(pg_temp.id('loja'), 2) = 0
    AND private.brizu_cobranca_da_reserva(pg_temp.id('loja'), 0) = 0, 'A3: valor do sinal');
  SELECT * INTO r FROM pg_temp.pagina('11933334362', 1);
  PERFORM pg_temp.confere(r.ok AND (SELECT payment_hold_until > now() FROM public.appointments WHERE id = r.appointment_id),
    'A3: com cobrança on-line, a página recusou ou não segurou o horário: ' || coalesce(r.error, ''));
  UPDATE public.appointments SET status = 'canceled', payment_hold_until = NULL WHERE id = r.appointment_id;

  -- a Sofia não cobra: recusa mesmo com sinal ligado, e a equipe recebe a conversa com o motivo
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (v_conv, pg_temp.id('loja'), 'inbound', 'pode marcar', clock_timestamp()) RETURNING id INTO v_msg;
  SELECT s.ok, s.erro INTO r FROM public.sofia_reservar_por_mensagem(v_msg, gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('prof'),
    pg_temp.id('serv'), pg_temp.id('sem'), pg_temp.hora(2), pg_temp.hora(3), 50, NULL, NULL, false) s;
  PERFORM pg_temp.confere(NOT r.ok AND r.erro = 'limite_do_numero', 'A4: a Sofia marcou: ' || coalesce(r.erro, 'ok'));
  PERFORM pg_temp.confere((SELECT human_requested AND aviso_para_equipe LIKE '%já faltou outras vezes%'
      FROM public.whatsapp_conversations WHERE id = v_conv), 'A4: a equipe não recebeu a conversa com o motivo');
  SELECT b.ok, b.error INTO r FROM public.book_appointment_whatsapp(
    _shop_id => pg_temp.id('loja'), _professional_id => pg_temp.id('prof'), _service_id => pg_temp.id('serv'),
    _starts_at => pg_temp.hora(2), _ends_at => pg_temp.hora(3), _guest_name => 'Quem Escreveu', _guest_phone => '11933334362',
    _conversation_id => v_conv::text) b;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'limite_do_numero', 'A4: o WhatsApp marcou: ' || coalesce(r.error, 'ok'));
  SELECT b.ok, b.error INTO r FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'),
    pg_temp.id('sem'), pg_temp.hora(2), pg_temp.hora(3), 50) b;
  PERFORM pg_temp.confere(r.ok, 'A4: a equipe foi barrada: ' || coalesce(r.error, ''));

  DELETE FROM public.tenant_payment_accounts WHERE shop_id = pg_temp.id('loja');
  -- entrou na conta e digitou o telefone barrado: responde pela própria ficha, que não tem falta
  SELECT * INTO r FROM pg_temp.pagina('11933334362', 4, pg_temp.id('conta'));
  PERFORM pg_temp.confere(r.error IS DISTINCT FROM 'numero_bloqueado', 'A5: a conta respondeu pelo telefone digitado');
  PERFORM pg_temp.horario('com', now() - make_interval(days => d), 'no_show') FROM generate_series(1, 2) d;
  SELECT * INTO r FROM pg_temp.pagina('11933334368', 6, pg_temp.id('conta'));
  PERFORM pg_temp.confere(r.error = 'numero_bloqueado', 'A5: a conta com faltas marcou digitando outro telefone: ' || coalesce(r.error, 'ok'));
  e := pg_temp.como(pg_temp.id('conta'), format(
    'SELECT coalesce(b.error, ''ok'') FROM public.book_appointment_customer(%L, %L, %L, %L, %L, %L) b',
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('com'), pg_temp.hora(6), pg_temp.hora(7)));
  PERFORM pg_temp.confere(e = 'numero_bloqueado', 'A4: a conta do cliente marcou: ' || e);
  PERFORM pg_temp.regra(false, 2);
  DELETE FROM public.appointments WHERE shop_id = pg_temp.id('loja');
  DELETE FROM private.brizu_registro_da_ficha;
END $$;

-- B1
DO $$
DECLARE a uuid; b uuid; v_pago uuid; v_aberto uuid; v_novo uuid; j jsonb; v_avisos bigint; o record;
BEGIN
  a := pg_temp.horario('sem', pg_temp.hora(0), 'pending');
  b := pg_temp.horario('sem', pg_temp.hora(1), 'confirmed');
  v_pago := pg_temp.horario('sem', pg_temp.hora(2), 'confirmed');
  v_aberto := pg_temp.horario('sem', pg_temp.hora(3), 'pending');
  PERFORM pg_temp.horario('sem', now() - interval '1 day', 'confirmed');
  PERFORM pg_temp.horario('com', pg_temp.hora(4), 'confirmed');
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, status, provider, idempotency_key, paid_at)
  VALUES (pg_temp.id('loja'), v_pago, 5000, 'PIX', 'PAID', 'STRIPE', 'agendamento:' || v_pago || ':1', now());
  UPDATE public.appointments SET payment_hold_until = now() + interval '30 minutes' WHERE id = v_aberto;

  j := pg_temp.ficha('sem');
  PERFORM pg_temp.confere(jsonb_array_length(j -> 'horarios') = 4
    AND (SELECT count(*) FROM jsonb_array_elements(j -> 'horarios') h WHERE (h ->> 'pagamento')::boolean) = 2, 'B1: a lista: ' || j::text);

  -- chegou horário novo depois que a pessoa abriu a lista; e a lista que inclui o pago também não passa
  v_novo := pg_temp.horario('sem', pg_temp.hora(5), 'pending');
  PERFORM pg_temp.confere(pg_temp.cancelar('sem', ARRAY[a, b]) ->> 'code' = 'lista_mudou', 'B1: cancelou com a lista velha');
  PERFORM pg_temp.confere(pg_temp.cancelar('sem', ARRAY[a, b, v_novo, v_pago]) ->> 'code' = 'lista_mudou', 'B1: aceitou o pago na lista');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = pg_temp.id('loja') AND status = 'canceled'),
    'B1: cancelou alguma coisa');

  SELECT count(*) INTO v_avisos FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'whatsapp';
  j := pg_temp.cancelar('sem', ARRAY[v_novo, b, a], true, 'reservas_falsas');
  PERFORM pg_temp.confere(j = '{"ok": true, "cancelados": 3}'::jsonb, 'B1: cancelar devolveu ' || j::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.appointments WHERE id IN (a, b, v_novo) AND status = 'canceled') = 3
    AND (SELECT count(*) FROM public.appointments WHERE id IN (v_pago, v_aberto) AND status IN ('pending', 'confirmed')) = 2,
    'B1: o pago ou o que está em cobrança saiu junto');
  -- na mesma transação todos têm o mesmo created_at: o aviso dos vários é o que leva a lista
  SELECT * INTO o FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'whatsapp' AND payload ? 'horarios';
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'whatsapp') = v_avisos + 1
    AND o.aggregate_id = a AND jsonb_array_length(o.payload -> 'horarios') = 3 AND o.payload ->> 'status' = 'canceled',
    'B1: o aviso não foi um só, com os três horários');
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements_text(o.payload -> 'horarios_ids') WITH ORDINALITY i(id, n)
      JOIN jsonb_array_elements_text(o.payload -> 'horarios') WITH ORDINALITY h(inicio, n) USING (n)
      JOIN public.appointments x ON x.id = i.id::uuid AND x.starts_at = h.inicio::timestamptz
     WHERE x.id IN (a, b, v_novo)) = 3,
    'B1: os ids do aviso não batem com as datas, na ordem: ' || o.payload::text);
  PERFORM pg_temp.confere(private.brizu_numero_bloqueado(pg_temp.id('loja'), '11933334362'), 'B1: não bloqueou junto');
  -- a segunda pessoa, com a mesma lista na tela
  PERFORM pg_temp.confere(pg_temp.cancelar('sem', ARRAY[a, b, v_novo]) ->> 'code' = 'lista_mudou', 'B1: cancelou duas vezes');

  -- sem escolher avisar, nenhuma mensagem
  SELECT count(*) INTO v_avisos FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'whatsapp';
  a := (pg_temp.ficha('com') #>> '{horarios,0,id}')::uuid;
  PERFORM pg_temp.confere((pg_temp.cancelar('com', ARRAY[a]) ->> 'ok')::boolean, 'B1: não cancelou o da conta');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'whatsapp') = v_avisos,
    'B1: avisou sem pedir');
END $$;

-- B2: 'sem' tem três cancelados juntos (0, 1 e 5); outra pessoa ocupa a vaga 1
DO $$
DECLARE v_lote text; j jsonb; v_pacote_antes integer; v_h uuid;
BEGIN
  v_lote := pg_temp.ficha('sem') #>> '{volta,lote}';
  PERFORM pg_temp.confere(v_lote IS NOT NULL, 'B2: a ficha não oferece a volta');
  PERFORM pg_temp.confere((pg_temp.de_novo('com', v_lote) ->> 'marcados')::int = 0, 'B2: outra ficha usou o lote');
  PERFORM pg_temp.horario('com', pg_temp.hora(1), 'confirmed');
  UPDATE public.appointments SET atendido_nome = 'Filho', price = 40 WHERE client_id = pg_temp.id('sem') AND starts_at = pg_temp.hora(0);
  j := pg_temp.de_novo('sem', v_lote);
  PERFORM pg_temp.confere((j ->> 'marcados')::int = 2 AND jsonb_array_length(j -> 'falhas') = 1 AND (j #>> '{falhas,0,ocupado}')::boolean,
    'B2: marcar de novo devolveu ' || j::text);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointments WHERE client_id = pg_temp.id('sem') AND starts_at = pg_temp.hora(0)
      AND status = 'confirmed' AND price = 40 AND atendido_nome = 'Filho'), 'B2: o horário voltou sem o preço ou sem o nome');
  j := pg_temp.de_novo('sem', v_lote);
  PERFORM pg_temp.confere((j ->> 'marcados')::int = 0, 'B2: marcou duas vezes: ' || j::text);

  UPDATE private.brizu_cancelados_juntos SET cancelado_em = now() - interval '24 hours 1 minute';
  PERFORM pg_temp.confere(pg_temp.ficha('sem') ->> 'volta' IS NULL, 'B2: oferece a volta depois de 24 horas');
  DELETE FROM public.appointments WHERE client_id = pg_temp.id('com') AND starts_at = pg_temp.hora(1);
  PERFORM pg_temp.confere((pg_temp.de_novo('sem', v_lote) ->> 'marcados')::int = 0, 'B2: marcou de novo depois de 24 horas');

  -- pacote: a sessão volta no cancelamento e é usada de novo na volta
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids)
  VALUES (pg_temp.id('sp'), pg_temp.id('loja'), 'Pacote de 4', 4, ARRAY[pg_temp.id('serv')]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, expires_at)
  VALUES (pg_temp.id('cp'), pg_temp.id('loja'), pg_temp.id('com'), pg_temp.id('sp'), 4, 0, now() + interval '90 days');
  SET LOCAL session_replication_role = origin;
  j := pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_agendar_com_pacote(%L, %L, %L, %L, %L, %L, %L)::text', pg_temp.id('loja'),
    pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('com'), pg_temp.hora(8), pg_temp.hora(9), pg_temp.id('cp')))::jsonb;
  PERFORM pg_temp.confere((j ->> 'ok')::boolean, 'B2: a prova precisa de um horário no pacote: ' || j::text);
  v_h := (j ->> 'appointment_id')::uuid;
  PERFORM pg_temp.confere((pg_temp.cancelar('com', ARRAY[v_h]) ->> 'ok')::boolean, 'B2: não cancelou o do pacote');
  SELECT sessions_used INTO v_pacote_antes FROM public.client_packages WHERE id = pg_temp.id('cp');
  PERFORM pg_temp.confere(v_pacote_antes = 0, 'B2: a sessão não voltou ao pacote');
  j := pg_temp.de_novo('com', pg_temp.ficha('com') #>> '{volta,lote}');
  PERFORM pg_temp.confere((j ->> 'marcados')::int = 1 AND (SELECT sessions_used = 1 FROM public.client_packages WHERE id = pg_temp.id('cp')),
    'B2: o horário do pacote voltou de graça ou não voltou: ' || j::text);
END $$;

-- B3
DO $$
DECLARE v_h uuid; e text;
BEGIN
  v_h := (pg_temp.ficha('com') #>> '{horarios,0,id}')::uuid;
  INSERT INTO public.subscription_overrides (shop_id, new_plan, action, source, reason, granted_by, active)
  VALUES (pg_temp.id('loja'), 'free', 'block', 'manual', 'prova 3467', pg_temp.id('dona'), true);
  e := pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_cancelar_do_numero(%L, %L, false)::text', pg_temp.id('com'), ARRAY[v_h]));
  PERFORM pg_temp.confere(e = 'shop_read_only', 'B3: bloqueado pela plataforma cancelou: ' || e);
  e := pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_mudar_regra_de_faltas(%L, true, 2)::text', pg_temp.id('loja')));
  PERFORM pg_temp.confere(e = 'shop_read_only', 'B3: bloqueado pela plataforma mudou a regra: ' || e);
  DELETE FROM public.subscription_overrides WHERE shop_id = pg_temp.id('loja');
  UPDATE public.shops SET trial_ends_at = now() - interval '1 day' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere((pg_temp.cancelar('com', ARRAY[v_h]) ->> 'ok')::boolean, 'B3: com o plano vencido não cancelou');
  UPDATE public.shops SET trial_ends_at = now() + interval '20 days' WHERE id = pg_temp.id('loja');
END $$;

-- B4: mãe e filha com o mesmo telefone. A lista diz de quem é cada horário, e o registro fica em cada ficha
DO $$
DECLARE a uuid; b uuid; j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  -- um número só é de uma ficha; a segunda com ele espera conferência (clients_shop_fone_nacional_uniq)
  INSERT INTO public.clients (id, shop_id, name, phone, telefone_em_conciliacao) VALUES
    (pg_temp.id('mae'), pg_temp.id('loja'), 'Mãe Prova', '11933334355', false), (pg_temp.id('filha'), pg_temp.id('loja'), 'Filha Prova', '11933334355', true);
  SET LOCAL session_replication_role = origin;
  a := pg_temp.horario('mae', pg_temp.hora(10), 'confirmed');
  b := pg_temp.horario('filha', pg_temp.hora(11), 'confirmed');
  j := pg_temp.ficha('mae');
  PERFORM pg_temp.confere(j #>> '{horarios,0,de}' IS NULL AND j #>> '{horarios,1,de}' = 'Filha Prova', 'B4: a lista não diz de quem é: ' || j::text);
  PERFORM pg_temp.confere((pg_temp.cancelar('mae', ARRAY[a, b]) ->> 'cancelados')::int = 2, 'B4: não cancelou os dois');
  PERFORM pg_temp.confere(pg_temp.ficha('mae') #>> '{registro,0,quantos}' = '1' AND pg_temp.ficha('filha') #>> '{registro,0,quantos}' = '1',
    'B4: o registro não ficou nas duas fichas');
  PERFORM pg_temp.confere((pg_temp.de_novo('mae', pg_temp.ficha('mae') #>> '{volta,lote}') ->> 'marcados')::int = 2
    AND pg_temp.ficha('filha') #>> '{registro,0,acao}' = 'marcou_de_novo', 'B4: marcar de novo não chegou às duas fichas');
END $$;

-- C
DO $$
DECLARE v_conta constant uuid := pg_temp.id('conta'); v_ficha constant uuid := pg_temp.id('com'); j jsonb; v_acoes text;
BEGIN
  DELETE FROM private.brizu_registro_da_ficha;
  PERFORM pg_temp.como(pg_temp.id('dona'), format('SELECT public.brizu_bloquear_ficha(%L, %L)::text', v_ficha, m))
    FROM unnest(ARRAY['faltas', 'conduta', NULL, NULL]) WITH ORDINALITY x(m, n);
  SELECT string_agg(acao, ',' ORDER BY id) INTO v_acoes FROM private.brizu_registro_da_ficha;
  PERFORM pg_temp.confere(v_acoes = 'bloqueou,renovou,desbloqueou', 'C: o registro ficou ' || coalesce(v_acoes, 'vazio'));
  PERFORM pg_temp.confere((SELECT bool_and(feito_por = pg_temp.id('dona')) FROM private.brizu_registro_da_ficha), 'C: sem quem fez');

  j := jsonb_path_query_first(public.exportar_dados_do_titular(v_conta, NULL, NULL),
    '$.arquivo.fichas[*] ? (@.ficha_id == $f)', jsonb_build_object('f', v_ficha));
  PERFORM pg_temp.confere(jsonb_array_length(j -> 'decisoes_sobre_marcar') = 3 AND NOT j -> 'decisoes_sobre_marcar' @> '[{"quem": "Equipe"}]',
    'C: a cópia do titular: ' || coalesce((j -> 'decisoes_sobre_marcar')::text, 'nada'));

  UPDATE private.brizu_registro_da_ficha SET feito_em = now() - interval '12 months 1 day' WHERE acao = 'bloqueou';
  UPDATE private.brizu_cancelados_juntos SET cancelado_em = now() - interval '3 days';
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_registro_da_ficha) = 2
    AND NOT EXISTS (SELECT 1 FROM private.brizu_cancelados_juntos), 'C: o vencido não foi descartado');

  PERFORM public.lgpd_pedir_exclusao_na_loja(v_conta, v_ficha, NULL);
  j := public.lgpd_anonimizar_ficha(pg_temp.id('dona'),
    (SELECT id FROM public.lgpd_pedidos_titular WHERE client_id = v_ficha AND status = 'aberto'));
  PERFORM pg_temp.confere(j ->> 'situacao' = 'anonimizado', 'C: anonimizar: ' || j::text);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_registro_da_ficha WHERE client_id = v_ficha), 'C: a anonimização deixou o registro');
  PERFORM pg_temp.confere(pg_temp.ficha('com') IS NULL, 'C: a ficha anonimizada ainda mostra faltas e horários');
END $$;

ROLLBACK;
