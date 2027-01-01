-- Prova da 20261124003411: quem reserva sem entrar na conta não descobre se o telefone é de cliente da loja.
--   P1 número com conta, sem conta e novo: mesma resposta e mesmo link; a ficha com conta não muda;
--   P2 a segunda reserva reaproveita a ficha a conferir; provar o telefone não a liga;
--   P3 "clientes que sumiram" não repete o número; o lembrete dela é a conferir; "1" com dois horários não confirma;
--   P4 no máximo 2 mensagens por dia por número e loja, sem contar de novo a mesma mensagem;
--   P5 mover o horário: quem pode, o que recusa, concluir antes ou depois, pontos uma vez só;
--   P6 cada papel, um a um; P7 quem atende passa a ler a ficha de saúde certa e deixa de ler a outra.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE TEMP TABLE horario (ini timestamptz, fim timestamptz) ON COMMIT DROP;
CREATE FUNCTION pg_temp.reserva(_fone text, OUT ok boolean, OUT appointment_id uuid, OUT client_id uuid, OUT error text)
LANGUAGE sql AS $f$
  SELECT r.* FROM horario h, LATERAL public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Quem Reservou', _fone, NULL, NULL,
    NULL, NULL) r
$f$;
-- horário direto na tabela, para os casos que não são a reserva
CREATE FUNCTION pg_temp.marca(_ficha uuid, _dias integer, _status public.appointment_status DEFAULT 'confirmed')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), _ficha,
          now() + make_interval(days => _dias), now() + make_interval(days => _dias, hours => 1), _status, 50)
  RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
-- o erro de mover como a pessoa _uid; NULL = moveu
CREATE FUNCTION pg_temp.move(_uid uuid, _horario uuid, _para uuid) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.brizu_mover_horario_para_a_ficha(_horario, _para);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', '', true);
    RETURN SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN NULL;
END $f$;
CREATE FUNCTION pg_temp.pontos(_ficha uuid) RETURNS integer LANGUAGE sql STABLE AS $f$
  SELECT coalesce((SELECT points FROM public.loyalty_accounts WHERE client_id = _ficha), 0)
$f$;

DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int; v_r record; v_ini timestamptz; v_x constant uuid := gen_random_uuid();
BEGIN
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes INTO v_loja, v_prof, v_serv, v_dur
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id) ORDER BY s.created_at LIMIT 1;
  PERFORM pg_temp.confere(v_loja IS NOT NULL, 'sem loja pronta para agendar no banco de teste');
  INSERT INTO ids SELECT 'dona', owner_id FROM public.shops WHERE id = v_loja;
  INSERT INTO ids VALUES ('loja', v_loja), ('prof', v_prof), ('serv', v_serv), ('conta', v_x);
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja
     AND private.brizu_cadastro_fone_nacional(phone) IN ('11933334110', '11933334111', '11933334112');
  INSERT INTO auth.users (id, email) VALUES (v_x, '3411-' || v_x || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id)
  VALUES (v_loja, 'Com Conta', '11933334111', '3411@teste.invalid', v_x) RETURNING id INTO v_r;
  INSERT INTO ids VALUES ('com', v_r.id);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem Conta', '11933334112') RETURNING id INTO v_r;
  INSERT INTO ids VALUES ('sem', v_r.id);
  SET LOCAL session_replication_role = origin;
  FOR v_ini IN SELECT g FROM generate_series(date_trunc('day', now() + interval '40 days') + interval '9 hours',
      date_trunc('day', now() + interval '43 days') + interval '17 hours', interval '15 minutes') g LOOP
    DELETE FROM horario;
    INSERT INTO horario VALUES (v_ini, v_ini + make_interval(mins => v_dur));
    SELECT * INTO v_r FROM pg_temp.reserva('11933334110');
    EXIT WHEN v_r.ok;
    PERFORM pg_temp.confere(v_r.error IN ('slot_taken', 'outside_business_hours', 'blocked',
      'professional_busy_google_calendar'), 'sonda: erro inesperado ' || coalesce(v_r.error, ''));
  END LOOP;
  PERFORM pg_temp.confere(coalesce(v_r.ok, false), 'nenhum horário livre para a prova');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  DELETE FROM public.clients WHERE id = v_r.client_id;
END $$;

-- P1 e P2
DO $$
DECLARE
  v_antes jsonb := (SELECT to_jsonb(c) FROM public.clients c WHERE c.id = pg_temp.id('com'));
  v_fone text; v_r record; v_link boolean; v_jeito text; v_primeiro text; v_ficha uuid;
BEGIN
  FOREACH v_fone IN ARRAY ARRAY['11933334110', '11933334112', '11933334111', '+55 (11) 93333-4111'] LOOP
    SELECT * INTO v_r FROM pg_temp.reserva(v_fone);
    -- o link também: horário sem link diria o mesmo que a recusa
    v_link := public.brizu_criar_link_do_horario(v_r.appointment_id, md5(v_fone) || md5(random()::text));
    v_jeito := concat_ws('|', v_r.ok, v_r.error, v_r.client_id IS NOT NULL, v_link,
      (SELECT concat_ws('|', a.status, a.price, a.client_id = v_r.client_id) FROM public.appointments a
        WHERE a.id = v_r.appointment_id));
    v_primeiro := coalesce(v_primeiro, v_jeito);
    PERFORM pg_temp.confere(v_r.ok AND v_link AND v_jeito = v_primeiro,
      'P1: ' || v_fone || ' respondeu "' || v_jeito || '" e o número novo "' || v_primeiro || '"');
    IF v_fone LIKE '%4111' THEN
      v_ficha := coalesce(v_ficha, v_r.client_id);
      PERFORM pg_temp.confere(v_r.client_id = v_ficha AND v_ficha <> pg_temp.id('com'),
        'P2: a segunda reserva não usou a mesma ficha a conferir');
    END IF;
    -- horário ocupado: a mesma recusa para os três
    PERFORM pg_temp.confere((SELECT error FROM pg_temp.reserva(v_fone)) = 'slot_taken', 'P1: recusa diferente em ' || v_fone);
    DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  END LOOP;
  INSERT INTO ids VALUES ('pend', v_ficha);
  PERFORM pg_temp.confere((SELECT to_jsonb(c) FROM public.clients c WHERE c.id = pg_temp.id('com')) = v_antes,
    'P1: a ficha com conta mudou');
  PERFORM pg_temp.confere((SELECT telefone_em_conciliacao AND auth_user_id IS NULL AND email IS NULL
                             FROM public.clients WHERE id = v_ficha), 'P2: a ficha a conferir nasceu diferente');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao g
    WHERE g.shop_id = pg_temp.id('loja') AND v_ficha = ANY (g.client_ids)), 'P2: não aparece em "Possíveis duplicadas"');
END $$;

-- P3
DO $$
DECLARE v_a uuid; v_b uuid; v_conv uuid;
BEGIN
  v_a := pg_temp.marca(pg_temp.id('pend'), 50);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.brizu_horarios_a_conferir(ARRAY[v_a])), 'P3: lembrete normal');
  v_a := pg_temp.marca(pg_temp.id('sem'), 51);
  v_b := pg_temp.marca(pg_temp.id('sem'), 52);
  UPDATE public.appointments SET reminder_24h_sent_at = now() WHERE id IN (v_a, v_b);
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status)
  VALUES (pg_temp.id('loja'), '5511933334112', 'open') RETURNING id INTO v_conv;
  PERFORM pg_temp.confere(public.brizu_confirmar_presenca(pg_temp.id('loja'), '5511933334112') ->> 'resultado' = 'duvida',
    'P3: "1" com dois horários abertos não ficou em dúvida');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments
    WHERE id IN (v_a, v_b) AND client_confirmed_at IS NOT NULL), 'P3: "1" confirmou um dos dois');
  PERFORM pg_temp.confere((SELECT human_requested AND aviso_para_equipe LIKE 'Respondeu 1%'
    FROM public.whatsapp_conversations WHERE id = v_conv), 'P3: a equipe não foi avisada');
  UPDATE public.appointments SET reminder_24h_sent_at = NULL WHERE id = v_b;
  PERFORM pg_temp.confere(public.brizu_confirmar_presenca(pg_temp.id('loja'), '5511933334112') ->> 'resultado' = 'confirmado',
    'P3: com um só, "1" não confirmou');
  PERFORM pg_temp.confere((SELECT client_confirmed_at IS NOT NULL FROM public.appointments WHERE id = v_a)
    AND (SELECT client_confirmed_at IS NULL FROM public.appointments WHERE id = v_b), 'P3: com um só, "1" não confirmou o certo');
  DELETE FROM public.appointments WHERE client_id IN (pg_temp.id('sem'), pg_temp.id('pend'));
END $$;

-- P4
DO $$
DECLARE v_a uuid := pg_temp.marca(pg_temp.id('pend'), 53); v_b uuid := pg_temp.marca(pg_temp.id('pend'), 54);
        v_c uuid := pg_temp.marca(pg_temp.id('com'), 55);
BEGIN
  INSERT INTO private.brizu_reserva_sem_login (appointment_id) VALUES (v_a), (v_b);
  PERFORM pg_temp.confere(public.brizu_aviso_da_reserva_liberado(v_a, 'confirmation')
    AND public.brizu_aviso_da_reserva_liberado(v_a, 'confirmation')
    AND public.brizu_aviso_da_reserva_liberado(v_b, 'confirmation'), 'P4: as duas primeiras não saíram');
  PERFORM pg_temp.confere(NOT public.brizu_aviso_da_reserva_liberado(v_b, 'reminder'), 'P4: a terceira do dia saiu');
  PERFORM public.brizu_aviso_da_reserva_liberado(v_b, 'reminder');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.appointment_status_history
    WHERE appointment_id = v_b AND evento = 'aviso_segurado') = 1, 'P4: a equipe não vê, uma vez, o que não saiu');
  PERFORM pg_temp.confere(public.brizu_aviso_da_reserva_liberado(v_c, 'reminder'), 'P4: segurou o aviso de quem tem conta');
  UPDATE private.brizu_aviso_da_reserva SET liberado_em = now() - interval '2 days';
  PERFORM pg_temp.confere(public.brizu_aviso_da_reserva_liberado(v_b, 'reminder'), 'P4: o limite não virou com o dia');
  -- quem usa o número desligou o WhatsApp: a ficha a conferir também não recebe
  INSERT INTO private.brizu_canais_de_aviso (user_id, canal, modo) VALUES (pg_temp.id('conta'), 'whatsapp', 'nunca');
  PERFORM pg_temp.confere(NOT public.brizu_aviso_da_reserva_liberado(v_a, 'reminder'), 'P4: ignorou quem desligou o WhatsApp');
  DELETE FROM private.brizu_canais_de_aviso WHERE user_id = pg_temp.id('conta');
  DELETE FROM public.appointments WHERE id IN (v_a, v_b, v_c);
END $$;

-- P5
DO $$
DECLARE
  v_dona constant uuid := pg_temp.id('dona'); v_pend constant uuid := pg_temp.id('pend'); v_com constant uuid := pg_temp.id('com');
  v_prof constant uuid := gen_random_uuid(); v_fora constant uuid := gen_random_uuid(); v_h uuid; v_e text; v_n integer; v_base integer := pg_temp.pontos(v_com);
BEGIN
  v_h := pg_temp.marca(v_pend, 56);
  -- quem reservou, a própria cliente e uma ficha de outro número
  PERFORM pg_temp.confere(pg_temp.move(gen_random_uuid(), v_h, v_com) = 'sem_permissao', 'P5: estranho moveu');
  PERFORM pg_temp.confere(pg_temp.move(pg_temp.id('conta'), v_h, v_com) = 'sem_permissao', 'P5: a cliente moveu');
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, pg_temp.id('sem')) = 'ficha_de_destino_nao_serve', 'P5: outro número');
  -- profissional da loja não é gestão nem recepção
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_prof, '3411-p-' || v_prof || '@teste.invalid');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), v_prof, 'professional');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.move(v_prof, v_h, v_com) = 'sem_permissao', 'P5: profissional moveu');
  -- a dona de outro estabelecimento: manda no dela, não neste
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_fora, '3411-f-' || v_fora || '@teste.invalid');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, ramos)
  VALUES (v_fora, v_fora, 'Outra 3411', '3411-' || v_fora, 'America/Sao_Paulo', ARRAY['barbearia']);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_fora, v_fora, 'owner');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(public.is_shop_staff(v_fora, v_fora), 'P5: a dona de fora devia mandar no estabelecimento dela');
  PERFORM pg_temp.confere(pg_temp.move(v_fora, v_h, v_com) = 'sem_permissao', 'P5: a dona de outro estabelecimento moveu');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointment_status_history WHERE appointment_id = v_h AND evento = 'ficha')
    AND (SELECT client_id FROM public.appointments WHERE id = v_h) = v_pend, 'P5: a recusa deixou rastro ou moveu');
  -- pagamento aberto espera; reserva segurada também
  UPDATE public.appointments SET payment_hold_until = now() + interval '10 minutes' WHERE id = v_h;
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) = 'horario_nao_move_pagamento_aberto', 'P5: moveu com pagamento aberto');
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = v_h;

  -- concluir e depois mover: o lançamento vai, uma vez só
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'completed' WHERE id = v_h;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.loyalty_transactions (shop_id, client_id, appointment_id, kind, points_delta, cashback_delta_cents)
  VALUES (pg_temp.id('loja'), v_pend, v_h, 'earn_points', 7, 0);
  v_e := pg_temp.move(v_dona, v_h, v_com);
  PERFORM pg_temp.confere(v_e IS NULL, 'P5: não moveu: ' || coalesce(v_e, ''));
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) IS NULL, 'P5: repetir deu erro');
  PERFORM pg_temp.confere(pg_temp.pontos(v_pend) = 0 AND pg_temp.pontos(v_com) = v_base + 7, 'P5: pontos não foram uma vez só');
  PERFORM pg_temp.confere((SELECT client_id FROM public.appointments WHERE id = v_h) = v_com
    AND (SELECT count(*) FROM public.loyalty_transactions WHERE appointment_id = v_h AND client_id = v_com) = 1,
    'P5: o horário ou o lançamento ficou para trás');
  SELECT count(*) INTO v_n FROM public.audit_logs
   WHERE entity_id = v_h AND action = 'appointment.moved_to_client' AND actor_id = v_dona;
  PERFORM pg_temp.confere(v_n = 1, 'P5: registro de quem moveu: ' || v_n);
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(feito_por = v_dona) FROM public.appointment_status_history
    WHERE appointment_id = v_h AND evento = 'ficha'), 'P5: o histórico do horário não diz quem moveu');

  -- mover e depois concluir: nada fica na ficha a conferir
  v_h := pg_temp.marca(v_pend, 57);
  INSERT INTO private.brizu_reserva_sem_login (appointment_id) VALUES (v_h);
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) IS NULL, 'P5: não moveu o em aberto');
  INSERT INTO public.loyalty_transactions (shop_id, client_id, appointment_id, kind, points_delta, cashback_delta_cents)
  VALUES (pg_temp.id('loja'), v_com, v_h, 'earn_points', 5, 0);
  PERFORM pg_temp.confere(pg_temp.pontos(v_pend) = 0 AND pg_temp.pontos(v_com) = v_base + 12, 'P5: pontos depois de mover');

  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_reserva_sem_login WHERE appointment_id = v_h),
    'P5: o horário conferido ainda disputa o limite do número');

  -- registro técnico é imutável: recusa com motivo, sem erro no meio
  v_h := pg_temp.marca(v_pend, 59);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.nail_service_records (shop_id, client_id, appointment_id) VALUES (pg_temp.id('loja'), v_pend, v_h);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) = 'horario_nao_move_registro_tecnico', 'P5: registro técnico');
  v_h := pg_temp.marca(v_pend, 60);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.procedure_records (shop_id, client_id, appointment_id) VALUES (pg_temp.id('loja'), v_pend, v_h);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) = 'horario_nao_move_registro_tecnico',
    'P5: registro do atendimento (imutável desde a 3176)');
  PERFORM pg_temp.confere((SELECT client_id FROM public.appointments WHERE id = v_h) = v_pend
    AND (SELECT client_id FROM public.procedure_records WHERE appointment_id = v_h) = v_pend,
    'P5: a recusa pelo registro deixou algo no caminho');

  -- a ficha de saúde é da pessoa, não do horário: cada uma continua só com a sua
  v_h := pg_temp.marca(v_pend, 61);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers)
  VALUES (pg_temp.id('loja'), v_pend, '{"de":"3411-pend"}'), (pg_temp.id('loja'), v_com, '{"de":"3411-com"}');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) IS NULL, 'P5: não moveu quem tem ficha de saúde');
  PERFORM pg_temp.confere((SELECT client_id FROM public.appointments WHERE id = v_h) = v_com,
    'P5: disse que moveu e não moveu');
  PERFORM pg_temp.confere((SELECT count(*) = 2
      AND bool_and(client_id = CASE answers->>'de' WHEN '3411-pend' THEN v_pend ELSE v_com END)
    FROM public.aesthetic_anamnesis WHERE answers->>'de' LIKE '3411-%'), 'P5: a ficha de saúde mudou de pessoa');

  -- toda tabela que guarda horário E ficha está na função: tabela nova sem decisão reprova aqui
  SELECT string_agg(x.tabela, ', ') INTO v_e FROM (
    SELECT c.relname::text AS tabela FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped
     WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace) AND c.relkind IN ('r', 'p')
       AND a.attname IN ('appointment_id', 'client_id')
     GROUP BY c.oid, c.relname HAVING count(*) = 2) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.prosrc ~ ('\m' || x.tabela || '\M')
     AND p.oid IN ('public.brizu_mover_horario_para_a_ficha(uuid,uuid)'::regprocedure,
                   'private.brizu_horario_nao_move(uuid)'::regprocedure));
  PERFORM pg_temp.confere(v_e IS NULL, 'P5: tabela com horário e ficha fora de mover: ' || coalesce(v_e, ''));
  -- e nenhuma delas recusa a troca de ficha no meio do caminho: todo gatilho que dispara nesse UPDATE está revisado
  -- abaixo, ou o horário é recusado antes, com motivo, e mover não toca na tabela. Gatilho novo reprova até ser revisado
  SELECT string_agg(DISTINCT x.tabela || ' (' || x.funcao || ')', ', ') INTO v_e FROM (
    SELECT c.relname::text AS tabela, f.proname::text AS funcao
      FROM pg_trigger g
      JOIN pg_proc f ON f.oid = g.tgfoid
      JOIN pg_class c ON c.oid = g.tgrelid
     WHERE NOT g.tgisinternal AND g.tgenabled <> 'D' AND (g.tgtype & 16) <> 0
       AND c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname IN ('appointment_id', 'converted_appointment_id'))
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname IN ('client_id', 'customer_id')
                      AND (g.tgattr::text = '' OR a.attnum = ANY (string_to_array(g.tgattr::text, ' ')::smallint[])))
       AND f.proname NOT IN (
         'update_updated_at_column',                     -- só a data
         'validate_loyalty_tenant_integrity',            -- pede a ficha do horário, que já mudou antes
         'enforce_coupon_redemption_tenant_integrity',   -- pede a mesma loja
         'brizu_falta_em_cobranca_congelada')            -- só falta cobrada, já recusada com motivo
  ) x
   WHERE (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.brizu_mover_horario_para_a_ficha(uuid,uuid)'::regprocedure)
           ~ ('\m' || x.tabela || '\M')
      OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'private.brizu_horario_nao_move(uuid)'::regprocedure)
           !~ ('\m' || x.tabela || '\M');
  PERFORM pg_temp.confere(v_e IS NULL, 'P5: gatilho pode recusar a troca de ficha sem motivo na tela: ' || coalesce(v_e, ''));

  -- pontos já gastos pela ficha a conferir: recusa e nada muda
  v_h := pg_temp.marca(v_pend, 58);
  INSERT INTO public.loyalty_transactions (shop_id, client_id, appointment_id, kind, points_delta, cashback_delta_cents)
  VALUES (pg_temp.id('loja'), v_pend, v_h, 'earn_points', 4, 0);
  UPDATE public.loyalty_accounts SET points = 1 WHERE client_id = v_pend;
  PERFORM pg_temp.confere(pg_temp.move(v_dona, v_h, v_com) = 'horario_nao_move_usa_pontos', 'P5: saldo gasto e moveu');
  PERFORM pg_temp.confere((SELECT client_id FROM public.appointments WHERE id = v_h) = v_pend
    AND pg_temp.pontos(v_com) = v_base + 12, 'P5: a recusa deixou o horário pela metade');

  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_mover_horario_para_a_ficha(uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_horarios_da_ficha_a_conferir(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_aviso_da_reserva_liberado(uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'private.brizu_ficha_pendente_da_reserva(uuid, text, text, uuid[])', 'EXECUTE')
    AND NOT has_table_privilege('service_role', 'private.brizu_reserva_sem_login', 'SELECT'), 'aberto para a API');
END $$;

-- P6: todos os papéis, nas duas funções abertas para quem entrou na conta
DO $$
DECLARE
  v_loja constant uuid := pg_temp.id('loja'); v_pend constant uuid := pg_temp.id('pend'); v_com constant uuid := pg_temp.id('com');
  v_papel text; v_pode boolean; v_uid uuid; v_h uuid; v_e text; v_dia integer := 70;
BEGIN
  FOR v_papel, v_pode IN VALUES
    ('dona', true), ('owner', true), ('admin', true), ('manager', true), ('reception', true),
    ('professional', false), ('cliente', false), ('estranho', false) LOOP
    v_uid := CASE v_papel WHEN 'dona' THEN pg_temp.id('dona') WHEN 'cliente' THEN pg_temp.id('conta') ELSE gen_random_uuid() END;
    IF v_papel NOT IN ('dona', 'cliente') THEN
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, email) VALUES (v_uid, '3411-' || v_papel || '-' || v_uid || '@teste.invalid');
      IF v_papel <> 'estranho' THEN
        INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_uid, v_papel::public.member_role);
      END IF;
      SET LOCAL session_replication_role = origin;
    END IF;
    v_dia := v_dia + 1;
    v_h := pg_temp.marca(v_pend, v_dia);

    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
    BEGIN
      v_e := CASE WHEN EXISTS (SELECT 1 FROM public.brizu_horarios_da_ficha_a_conferir(v_pend) x WHERE x.horario = v_h)
        THEN 'viu' ELSE 'não viu' END;
    EXCEPTION WHEN insufficient_privilege THEN
      v_e := SQLERRM;
    END;
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM pg_temp.confere(v_e = CASE WHEN v_pode THEN 'viu' ELSE 'sem_permissao' END, 'P6: lista, ' || v_papel || ': ' || v_e);

    v_e := coalesce(pg_temp.move(v_uid, v_h, v_com), 'moveu');
    PERFORM pg_temp.confere(v_e = CASE WHEN v_pode THEN 'moveu' ELSE 'sem_permissao' END, 'P6: mover, ' || v_papel || ': ' || v_e);
    PERFORM pg_temp.confere((SELECT client_id FROM public.appointments WHERE id = v_h) = CASE WHEN v_pode THEN v_com ELSE v_pend END,
      'P6: o horário não ficou onde devia, ' || v_papel);
  END LOOP;
END $$;

-- P7: quem atende lê a ficha de saúde da pessoa certa e deixa de ler a outra. A leitura é da 3176 (e o prazo, da 3444),
-- que entram na junção: sem elas não há leitura a provar, e o aviso diz que este bloco não rodou
CREATE FUNCTION pg_temp.le(_uid uuid, _ficha uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SELECT public.brizu_ficha_ler($1)' INTO v USING _ficha;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v #>> '{ficha,respostas,de}', v ->> 'code', v::text);
END $f$;
DO $$
DECLARE
  v_loja constant uuid := pg_temp.id('loja'); v_pend constant uuid := pg_temp.id('pend'); v_com constant uuid := pg_temp.id('com');
  v_uid constant uuid := gen_random_uuid(); v_prof constant uuid := gen_random_uuid(); v_h uuid; v_leu text;
BEGIN
  IF to_regprocedure('public.brizu_ficha_ler(uuid,uuid,uuid)') IS NULL THEN
    RAISE WARNING 'P7 NÃO RODOU: falta public.brizu_ficha_ler (3176)';
    RETURN;
  END IF;
  -- profissional só deste caso: não esbarra em outro horário nem em outro atendimento da mesma pessoa
  v_h := pg_temp.marca(v_pend, 90);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_uid, '3411-s-' || v_uid || '@teste.invalid');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_uid, 'professional');
  INSERT INTO public.professionals (id, shop_id, user_id, name, active) VALUES (v_prof, v_loja, v_uid, 'Quem Atende', true);
  UPDATE public.appointments
     SET professional_id = v_prof, starts_at = now() + interval '3 days', ends_at = now() + interval '3 days 1 hour'
   WHERE id = v_h;
  SET LOCAL session_replication_role = origin;
  -- as duas fichas de saúde vêm do P5
  v_leu := pg_temp.le(v_uid, v_pend) || ' / ' || pg_temp.le(v_uid, v_com);
  PERFORM pg_temp.confere(v_leu = '3411-pend / NAO_ENCONTRADO', 'P7: antes de mover leu ' || v_leu);
  PERFORM pg_temp.confere(pg_temp.move(pg_temp.id('dona'), v_h, v_com) IS NULL, 'P7: não moveu');
  v_leu := pg_temp.le(v_uid, v_pend) || ' / ' || pg_temp.le(v_uid, v_com);
  PERFORM pg_temp.confere(v_leu = 'NAO_ENCONTRADO / 3411-com', 'P7: depois de mover leu ' || v_leu);
END $$;

ROLLBACK;
