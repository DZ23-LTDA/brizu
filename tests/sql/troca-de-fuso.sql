-- Prova da 20261124003548: a troca de fuso do estabelecimento.
--   T1 nove papéis em ver e trocar; o fuso não muda por outro caminho; nulo, vazio e fora da lista são recusados;
--   T2 a prévia conta e não muda nada; versão antiga não troca;
--   T3 Manaus, Rio Branco, Noronha e a volta: a hora do relógio fica igual em horário, série, pagamento em curso, folga semanal,
--      feriado, dia fechado, férias em andamento, lista de espera, cupom, novidade e aviso na fila; vizinhos colados não se atropelam;
--      na volta, os mesmos instantes de antes. 23:30 do último dia do mês continua no mesmo dia;
--   T4 não se movem: passado, encerrado, cancelado, compromisso do Google, prazo de pagamento, outro estabelecimento;
--   T5 a presença confirmada fica; nenhum push nem WhatsApp nasce; o Google recebe a hora nova; a Sofia pergunta de novo;
--   T6 a trilha guarda quem, quando, de qual e para qual; o segundo toque não troca de novo;
--   T7 recusa com atendimento em andamento, com horário que cairia no passado e com mensagem saindo, e diz quando tentar;
--   T8 Bahia e São Paulo: nada se move; T9 estabelecimento sem plano; T10 horário de verão aparece na prévia;
--   T11 o lembrete que a troca faria pular; T12 "Marcar de novo" (só com a 3467 no banco); T13 a lista de fusos é uma só.
-- Duas trocas e reserva ao mesmo tempo: troca-de-fuso-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'), ('estranho'),
  ('dona2'), ('loja'), ('outra'), ('prof'), ('prof2'), ('serv'), ('ficha'), ('conversa'), ('pai');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- _dias a partir de hoje, no relógio de São Paulo
CREATE FUNCTION pg_temp.hora(_dias integer, _h text) RETURNS timestamptz LANGUAGE sql STABLE AS $f$
  SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + make_interval(days => _dias) + _h::interval)
         AT TIME ZONE 'America/Sao_Paulo' $f$;
CREATE FUNCTION pg_temp.sou(_n text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims', CASE WHEN _n = 'ninguem' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('sub', pg_temp.id(_n), 'role', 'authenticated')::text END, true) $f$;
CREATE FUNCTION pg_temp.previa(_fuso text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brizu_previa_da_troca_de_fuso(pg_temp.id('loja'), _fuso) $f$;
CREATE FUNCTION pg_temp.trocar(_fuso text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), _fuso, pg_temp.previa(_fuso) ->> 'versao') $f$;

DO $$
DECLARE v_loja uuid; v_dona uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3548-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona2');
  FOR v_loja, v_dona IN SELECT pg_temp.id('loja'), pg_temp.id('dona') UNION ALL SELECT pg_temp.id('outra'), pg_temp.id('dona2') LOOP
    INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, marketplace_visible, bookings_enabled, city, ramos)
    VALUES (v_loja, v_dona, 'Teste 3548', 'teste-3548-' || v_loja, 'America/Sao_Paulo', now() + interval '20 days', true, true, 'Prova',
            ARRAY['barbearia']);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner');
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('socia'), 'owner'), (pg_temp.id('loja'), pg_temp.id('admin'), 'admin'),
         (pg_temp.id('loja'), pg_temp.id('gerente'), 'manager'), (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception'),
         (pg_temp.id('loja'), pg_temp.id('profissional'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (pg_temp.id('prof'), pg_temp.id('loja'), 'P1', true), (pg_temp.id('prof2'), pg_temp.id('loja'), 'P2', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (pg_temp.id('serv'), pg_temp.id('loja'), 'Corte', 50, 30, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT pg_temp.id('loja'), pg_temp.id(p), pg_temp.id('serv') FROM unnest(ARRAY['prof', 'prof2']) p;
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
  VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Ana', '11933335481', pg_temp.id('cliente'));
  INSERT INTO public.whatsapp_conversations (id, shop_id, phone) VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), '5511933335481');
  SET LOCAL session_replication_role = origin;
END $$;

-- T1
DO $$
DECLARE v_papel text; v_viu text; v_trocou text; v_ruim text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'ninguem'] LOOP
    PERFORM pg_temp.sou(v_papel);
    BEGIN v_viu := pg_temp.previa('America/Manaus') ->> 'ok'; EXCEPTION WHEN insufficient_privilege THEN v_viu := 'nao'; END;
    BEGIN
      v_trocou := public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), 'America/Manaus', 'versão errada') ->> 'code';
    EXCEPTION WHEN insufficient_privilege THEN v_trocou := 'nao'; END;
    PERFORM pg_temp.confere(CASE WHEN v_papel IN ('dona', 'socia') THEN v_viu = 'true' AND v_trocou = 'PREVIA_MUDOU'
                                 ELSE v_viu = 'nao' AND v_trocou = 'nao' END, format('T1: %s viu %s e trocou %s', v_papel, v_viu, v_trocou));
  END LOOP;
  PERFORM pg_temp.sou('dona2');
  BEGIN PERFORM pg_temp.previa('America/Manaus'); RAISE EXCEPTION 'FALHOU: T1: a dona de outro estabelecimento viu';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.sou('dona');
  FOREACH v_ruim IN ARRAY ARRAY[NULL, '', 'America/New_York', 'Manaus', 'america/manaus', 'UTC'] LOOP
    BEGIN PERFORM pg_temp.previa(v_ruim); RAISE EXCEPTION 'FALHOU: T1: aceitou o fuso %', coalesce(v_ruim, 'nulo');
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  -- por fora da troca, ninguém: nem a dona pela API, nem o servidor, nem o banco
  FOREACH v_papel IN ARRAY ARRAY['authenticated', 'service_role', 'postgres'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_papel);
      UPDATE public.shops SET timezone = 'America/Manaus' WHERE id = pg_temp.id('loja');
      RAISE EXCEPTION 'FALHOU: T1: % mudou o fuso direto', v_papel;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
  END LOOP;
  BEGIN
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET timezone = 'America/New_York' WHERE id = pg_temp.id('loja');
    RAISE EXCEPTION 'FALHOU: T1: o banco aceitou um fuso fora da lista';
  EXCEPTION WHEN check_violation THEN NULL; END;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(NOT has_table_privilege('service_role', 'private.brizu_troca_de_fuso', 'SELECT')
    AND NOT has_function_privilege('authenticated', 'public.brizu_lembretes_da_troca()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.brizu_trocar_fuso_da_loja(uuid,text,text)', 'EXECUTE'), 'T1: porta aberta');
END $$;

-- o que está marcado. "igual" = a hora do relógio tem de ficar; "parado" = o instante tem de ficar
CREATE TEMP TABLE o_que (nome text PRIMARY KEY, regra text NOT NULL, sql text NOT NULL) ON COMMIT DROP;
CREATE FUNCTION pg_temp.marcar(_nome text, _prof text, _ini timestamptz, _min integer DEFAULT 30, _status text DEFAULT 'confirmed',
  _regra text DEFAULT 'igual') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := CASE WHEN _nome = 'serie-1' THEN pg_temp.id('pai') ELSE gen_random_uuid() END;
BEGIN
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, recurrence_parent_id)
  VALUES (v, pg_temp.id('loja'), pg_temp.id(_prof), pg_temp.id('serv'), pg_temp.id('ficha'), _ini, _ini + make_interval(mins => _min),
          _status::public.appointment_status, 50, CASE WHEN _nome LIKE 'serie-%' AND _nome <> 'serie-1' THEN pg_temp.id('pai') END);
  INSERT INTO o_que VALUES (_nome, _regra, format('SELECT starts_at, ends_at FROM public.appointments WHERE id = %L', v));
  RETURN v;
END $f$;
DO $$
DECLARE v uuid; v_ultimo integer; r jsonb; v_serie uuid; v_ev uuid;
BEGIN
  PERFORM pg_temp.sou('dona');
  SET LOCAL session_replication_role = replica;
  -- três colados na mesma cadeira, e um que cruza a meia-noite
  PERFORM pg_temp.marcar('colado-1', 'prof', pg_temp.hora(5, '09:00'));
  PERFORM pg_temp.marcar('colado-2', 'prof', pg_temp.hora(5, '09:30'));
  PERFORM pg_temp.marcar('colado-3', 'prof', pg_temp.hora(5, '10:00'), 180);
  PERFORM pg_temp.marcar('colado-4', 'prof', pg_temp.hora(5, '13:00'));
  PERFORM pg_temp.marcar('meia-noite', 'prof', pg_temp.hora(5, '23:45'));
  -- 23:30 do último dia do mês que vem
  v_ultimo := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') + interval '2 months' - interval '1 day')::date
              - (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  PERFORM pg_temp.marcar('fim-do-mes', 'prof2', pg_temp.hora(v_ultimo, '23:30'), 20);
  PERFORM pg_temp.marcar('serie-1', 'prof2', pg_temp.hora(8, '15:00'));
  PERFORM pg_temp.marcar('serie-2', 'prof2', pg_temp.hora(15, '15:00'));
  PERFORM pg_temp.marcar('serie-3', 'prof2', pg_temp.hora(22, '15:00'));
  v := pg_temp.marcar('pagando', 'prof2', pg_temp.hora(6, '11:00'), 30, 'pending');
  UPDATE public.appointments SET payment_hold_until = now() + interval '20 minutes' WHERE id = v;
  INSERT INTO o_que VALUES ('prazo-do-pagamento', 'parado',
    format('SELECT payment_hold_until, payment_hold_until FROM public.appointments WHERE id = %L', v));
  PERFORM pg_temp.marcar('passado', 'prof', pg_temp.hora(-3, '09:00'), 30, 'completed', 'parado');
  PERFORM pg_temp.marcar('esquecido-aberto', 'prof', pg_temp.hora(-2, '09:00'), 30, 'confirmed', 'parado');
  PERFORM pg_temp.marcar('cancelado', 'prof', pg_temp.hora(5, '11:00'), 30, 'canceled', 'parado');
  PERFORM pg_temp.marcar('falta', 'prof', pg_temp.hora(-1, '11:00'), 30, 'no_show', 'parado');
  UPDATE public.appointments SET client_confirmed_at = now() - interval '1 hour'
   WHERE starts_at = pg_temp.hora(5, '09:30') AND shop_id = pg_temp.id('loja');

  INSERT INTO public.appointment_holds (id, shop_id, professional_id, service_id, held_by, starts_at, ends_at, expires_at)
  VALUES (gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('prof2'), pg_temp.id('serv'), pg_temp.id('recepcao'), pg_temp.hora(6, '16:00'), pg_temp.hora(6, '16:30'),
          now() + interval '10 minutes') RETURNING id INTO v;
  INSERT INTO o_que VALUES ('reservado', 'igual', format('SELECT starts_at, ends_at FROM public.appointment_holds WHERE id = %L', v));

  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.hora(5, '14:00'), pg_temp.hora(5, '15:00'), 'Dentista', 'manual'),
         (pg_temp.id('loja'), NULL, pg_temp.hora(9, '00:00'), pg_temp.hora(10, '00:00'), 'Feriado', 'feriado_nacional:prova'),
         (pg_temp.id('loja'), NULL, pg_temp.hora(11, '00:00'), pg_temp.hora(12, '00:00'), 'Fechado', 'dia_fechado:prova'),
         (pg_temp.id('loja'), pg_temp.id('prof2'), pg_temp.hora(-2, '08:00'), pg_temp.hora(3, '18:00'), 'Férias', NULL),
         (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.hora(5, '16:00'), pg_temp.hora(5, '17:00'), 'Agenda pessoal', 'gcal:prova');
  INSERT INTO o_que SELECT b.title, CASE WHEN b.reason LIKE 'gcal%' THEN 'parado' WHEN b.title = 'Férias' THEN 'fim' ELSE 'igual' END,
         format('SELECT starts_at, ends_at FROM public.barber_schedule_blocks WHERE id = %L', b.id)
    FROM public.barber_schedule_blocks b WHERE b.shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  -- a folga semanal, pela porta de verdade
  r := public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), 1, 'Folga', ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1), pg_temp.id('prof2'),
                                           '18:00', '20:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a folga semanal não foi lançada: ' || r::text);
  v_serie := (r ->> 'id')::uuid;
  INSERT INTO o_que SELECT 'folga-' || row_number() OVER (ORDER BY b.starts_at), 'igual',
         format('SELECT starts_at, ends_at FROM public.barber_schedule_blocks WHERE id = %L', b.id)
    FROM public.barber_schedule_blocks b WHERE b.serie_id = v_serie;

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.barber_waiting_list (shop_id, client_id, service_id, window_start, window_end, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), pg_temp.id('serv'), pg_temp.hora(5, '14:00'), pg_temp.hora(5, '18:00'), 'waiting') RETURNING id INTO v;
  INSERT INTO o_que VALUES ('espera', 'igual', format('SELECT window_start, window_end FROM public.barber_waiting_list WHERE id = %L', v));
  INSERT INTO public.barber_waiting_list (shop_id, client_id, service_id, window_start, window_end, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), pg_temp.id('serv'), pg_temp.hora(5, '14:00'), pg_temp.hora(5, '18:00'), 'accepted') RETURNING id INTO v;
  INSERT INTO o_que VALUES ('espera-atendida', 'parado', format('SELECT window_start, window_end FROM public.barber_waiting_list WHERE id = %L', v));
  INSERT INTO public.coupons (shop_id, code, kind, value, expires_at)
  VALUES (pg_temp.id('loja'), 'PROVA3548', 'percent', 10, pg_temp.hora(7, '23:59')) RETURNING id INTO v;
  INSERT INTO o_que VALUES ('cupom', 'igual', format('SELECT expires_at, expires_at FROM public.coupons WHERE id = %L', v));
  INSERT INTO public.shop_news (shop_id, title, body, published_at, expires_at)
  VALUES (pg_temp.id('loja'), 'Novidade', 'x', pg_temp.hora(2, '08:00'), pg_temp.hora(9, '20:00')) RETURNING id INTO v;
  INSERT INTO o_que VALUES ('novidade', 'igual', format('SELECT published_at, expires_at FROM public.shop_news WHERE id = %L', v));
  INSERT INTO public.shop_news (shop_id, title, body, published_at, expires_at)
  VALUES (pg_temp.id('loja'), 'No ar', 'x', pg_temp.hora(-2, '08:00'), pg_temp.hora(9, '20:00')) RETURNING id INTO v;
  INSERT INTO o_que VALUES ('novidade-no-ar', 'fim', format('SELECT published_at, expires_at FROM public.shop_news WHERE id = %L', v));

  -- avisos esperando na fila: o cancelamento, a remarcação (de e para), a lista de espera e o cancelamento de vários
  INSERT INTO public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload)
  VALUES (pg_temp.id('loja'), 'appointment', pg_temp.id('pai'), 'APPOINTMENT_STATUS_CHANGED', 1, 'web', gen_random_uuid(), '{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at)
  SELECT pg_temp.id('loja'), v_ev, 'APPOINTMENT_STATUS_CHANGED', pg_temp.id('pai'), x.canal, x.st::public.outbox_status, x.p, now() - interval '1 minute'
    FROM (VALUES
      ('whatsapp', 'PENDING', jsonb_build_object('n', 'cancelou', 'starts_at', pg_temp.hora(5, '11:00'), 'status', 'canceled')),
      ('whatsapp', 'FAILED', jsonb_build_object('n', 'remarcou', 'starts_at', pg_temp.hora(5, '11:00'), 'ends_at', pg_temp.hora(5, '11:30'),
         'de', jsonb_build_object('starts_at', pg_temp.hora(4, '08:00')))),
      ('lista_espera', 'PENDING', jsonb_build_object('n', 'vaga', 'slot_start', pg_temp.hora(5, '11:00'), 'slot_end', pg_temp.hora(5, '11:30'))),
      ('whatsapp', 'PENDING', jsonb_build_object('n', 'varios', 'horarios', jsonb_build_array(pg_temp.hora(5, '11:00'), pg_temp.hora(6, '11:00')))),
      ('whatsapp', 'PENDING', jsonb_build_object('n', 'texto', 'text', 'Combinado: ' || pg_temp.hora(5, '11:00'))),
      ('whatsapp', 'DELIVERED', jsonb_build_object('n', 'saiu', 'starts_at', pg_temp.hora(5, '11:00')))) x(canal, st, p);
  INSERT INTO o_que
  SELECT 'fila-' || k.n || '-' || replace(k.caminho, ',', '-'), k.regra,
         format('SELECT (payload #>> %L)::timestamptz, (payload #>> %L)::timestamptz FROM public.outbox_events WHERE tenant_id = %L AND payload ->> ''n'' = %L',
                '{' || k.caminho || '}', '{' || k.caminho || '}', pg_temp.id('loja'), k.n)
    FROM (VALUES ('cancelou', 'starts_at', 'igual'), ('remarcou', 'starts_at', 'igual'), ('remarcou', 'ends_at', 'igual'),
                 ('remarcou', 'de,starts_at', 'igual'), ('vaga', 'slot_start', 'igual'), ('vaga', 'slot_end', 'igual'),
                 ('varios', 'horarios,0', 'igual'), ('varios', 'horarios,1', 'igual'), ('saiu', 'starts_at', 'parado')) k(n, caminho, regra);

  -- a mensagem que a Sofia já atendeu, uma proposta sem resposta e um pedido do painel esperando o "sim"
  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body)
  VALUES (pg_temp.id('conversa'), pg_temp.id('conversa'), pg_temp.id('loja'), 'inbound', 'oi');
  INSERT INTO public.sofia_reserva_da_mensagem (message_id, shop_id, ordinal, service_id, starts_at, professional_id, appointment_id, execucao_criacao, execucao_ultima)
  VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), 1, pg_temp.id('serv'), pg_temp.hora(5, '09:00'), pg_temp.id('prof'), pg_temp.id('pai'),
          gen_random_uuid(), gen_random_uuid());
  INSERT INTO o_que VALUES ('sofia-ja-marcou', 'igual',
    format('SELECT starts_at, starts_at FROM public.sofia_reserva_da_mensagem WHERE shop_id = %L', pg_temp.id('loja')));
  INSERT INTO private.sofia_propostas_whatsapp (shop_id, conversation_id, client_id)
  VALUES (pg_temp.id('loja'), pg_temp.id('conversa'), pg_temp.id('ficha'));
  INSERT INTO public.sofia_threads (id, shop_id, user_id) VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), pg_temp.id('dona'));
  INSERT INTO private.sofia_confirmacoes_acao (nonce, shop_id, user_id, thread_id, contexto, acao, pedido, pedido_hash, vence_em)
  VALUES (gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('dona'), pg_temp.id('conversa'), 'owner', 'agendar', '{}', repeat('a', 64), now() + interval '9 minutes');
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.retrato() RETURNS TABLE (nome text, regra text, ini timestamptz, fim timestamptz) LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM o_que ORDER BY o_que.nome LOOP
    nome := r.nome; regra := r.regra;
    EXECUTE r.sql INTO STRICT ini, fim;
    PERFORM pg_temp.confere(ini IS NOT NULL AND fim IS NOT NULL, 'a prova não achou ' || r.nome);
    RETURN NEXT;
  END LOOP;
END $f$;
CREATE TEMP TABLE antes ON COMMIT DROP AS SELECT * FROM pg_temp.retrato();
-- cada item contra o retrato de São Paulo
CREATE FUNCTION pg_temp.conferir_em(_fuso text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s (%s): %s a %s, era %s a %s', d.nome, d.regra, d.ini AT TIME ZONE _fuso, d.fim AT TIME ZONE _fuso,
                           a.ini AT TIME ZONE 'America/Sao_Paulo', a.fim AT TIME ZONE 'America/Sao_Paulo'), '; ') INTO v
    FROM pg_temp.retrato() d JOIN antes a USING (nome)
   WHERE NOT CASE d.regra
     WHEN 'igual' THEN d.ini AT TIME ZONE _fuso = a.ini AT TIME ZONE 'America/Sao_Paulo' AND d.fim AT TIME ZONE _fuso = a.fim AT TIME ZONE 'America/Sao_Paulo'
     WHEN 'fim' THEN d.ini = a.ini AND d.fim AT TIME ZONE _fuso = a.fim AT TIME ZONE 'America/Sao_Paulo'
     ELSE d.ini = a.ini AND d.fim = a.fim END;
  PERFORM pg_temp.confere(v IS NULL, format('em %s: %s', _fuso, v));
END $f$;

-- T2
DO $$
DECLARE p jsonb; r jsonb;
BEGIN
  PERFORM pg_temp.sou('socia');
  p := pg_temp.previa('America/Manaus');
  PERFORM pg_temp.confere((p ->> 'horarios')::integer = (SELECT count(*) FROM o_que WHERE o_que.regra = 'igual'
      AND o_que.nome ~ '^(colado|meia|fim-do|serie|pagando)'), 'T2: horários na prévia: ' || p::text);
  PERFORM pg_temp.confere((p ->> 'aguardando_pagamento')::integer = 1 AND (p ->> 'espera')::integer = 1 AND (p ->> 'cupons')::integer = 1
    AND (p ->> 'novidades')::integer = 2 AND (p ->> 'mudam_de_hora')::integer = 0 AND p -> 'impedimento' = 'null'::jsonb, 'T2: ' || p::text);
  PERFORM pg_temp.confere(p -> 'exemplos' -> 0 ->> 'cliente' = 'Ana'
    AND (p -> 'exemplos' -> 0 ->> 'quando')::timestamp = pg_temp.hora(5, '09:00') AT TIME ZONE 'America/Sao_Paulo', 'T2: exemplo: ' || (p ->> 'exemplos'));
  -- em Manaus, 15:00 passa a ser o instante das 16:00 daqui: o Dentista é das 14h, e o compromisso do Google às 16h daqui não se move
  PERFORM pg_temp.confere((p ->> 'choques_google')::integer = 0, 'T2: choque com o Google sem haver: ' || p::text);
  PERFORM pg_temp.conferir_em('America/Sao_Paulo');
  -- um horário a mais, e a prévia que a dona viu já não vale
  PERFORM pg_temp.marcar('novo', 'prof', pg_temp.hora(5, '15:30'));
  -- aqui tudo tem o mesmo now(): o aviso desta reserva passa a ser de antes, como seria
  UPDATE public.outbox_events SET created_at = now() - interval '1 minute' WHERE tenant_id = pg_temp.id('loja');
  r := public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), 'America/Manaus', p ->> 'versao');
  PERFORM pg_temp.confere(r ->> 'code' = 'PREVIA_MUDOU' AND r #>> '{previa,versao}' <> p ->> 'versao', 'T2: versão antiga: ' || r::text);
  PERFORM pg_temp.confere((r #>> '{previa,choques_google}')::integer = 1, 'T2: 15:30 de Manaus cai no compromisso das 16h: ' || r::text);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('loja')), 'T2: a recusa deixou trilha');
  r := public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), 'America/Manaus', NULL);
  PERFORM pg_temp.confere(r ->> 'code' = 'PREVIA_MUDOU', 'T2: sem versão: ' || r::text);
END $$;
DROP TABLE antes;
CREATE TEMP TABLE antes ON COMMIT DROP AS SELECT * FROM pg_temp.retrato();

-- T3 a T6
DO $$
DECLARE v_fuso text; r jsonb; v_eventos bigint; v_presenca timestamptz; n integer := 0; v_dia date; t record;
BEGIN
  PERFORM pg_temp.sou('dona');
  SELECT client_confirmed_at INTO STRICT v_presenca FROM public.appointments WHERE client_confirmed_at IS NOT NULL AND shop_id = pg_temp.id('loja');
  SELECT count(*) INTO v_eventos FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel IN ('push', 'whatsapp', 'lista_espera');
  v_dia := private.brizu_dia_da_loja(pg_temp.id('loja'), (SELECT a.ini FROM antes a WHERE a.nome = 'fim-do-mes'));
  FOREACH v_fuso IN ARRAY ARRAY['America/Manaus', 'America/Rio_Branco', 'America/Noronha', 'America/Sao_Paulo'] LOOP
    r := pg_temp.trocar(v_fuso);
    n := n + 1;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT (r ->> 'ja_estava')::boolean, format('T3: %s: %s', v_fuso, r));
    PERFORM pg_temp.conferir_em(v_fuso);
    PERFORM pg_temp.confere((SELECT s.timezone = v_fuso AND s.fuso_escolhido = v_fuso AND s.fuso_confirmado_em IS NOT NULL
      FROM public.shops s WHERE s.id = pg_temp.id('loja')), 'T3: o estabelecimento não ficou em ' || v_fuso);
    PERFORM pg_temp.confere(private.brizu_dia_da_loja(pg_temp.id('loja'), (SELECT x.ini FROM pg_temp.retrato() x WHERE x.nome = 'fim-do-mes')) = v_dia,
      'T3: 23:30 do último dia do mês mudou de dia em ' || v_fuso);
    PERFORM pg_temp.confere((SELECT count(*) FROM public.appointments WHERE shop_id = pg_temp.id('loja') AND client_confirmed_at = v_presenca) = 1,
      'T5: a presença confirmada se perdeu em ' || v_fuso);
    PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja')
      AND channel IN ('push', 'whatsapp', 'lista_espera')) = v_eventos, 'T5: a troca avisou alguém em ' || v_fuso);
    SELECT * INTO t FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('loja') ORDER BY feita_em DESC LIMIT 1;
    PERFORM pg_temp.confere(t.para = v_fuso AND t.trocado_por = pg_temp.id('dona') AND t.feita_em BETWEEN now() AND clock_timestamp()
      AND (t.resumo ->> 'horarios')::integer = 11 AND NOT t.resumo ? 'exemplos', 'T6: trilha: ' || to_jsonb(t)::text);
    r := public.brizu_trocar_fuso_da_loja(pg_temp.id('loja'), v_fuso, 'qualquer');
    PERFORM pg_temp.confere((r ->> 'ja_estava')::boolean AND (SELECT count(*) FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('loja')) = n,
      'T6: o segundo toque trocou de novo: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pg_temp.retrato() d JOIN antes a USING (nome) WHERE (d.ini, d.fim) IS DISTINCT FROM (a.ini, a.fim)),
    'T3: a volta não devolveu os mesmos instantes');
  PERFORM pg_temp.confere((SELECT count(DISTINCT aggregate_id) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja')
    AND channel = 'google_sync' AND event_type = 'APPOINTMENT_UPDATED') = 11, 'T5: o Google não recebeu a hora nova');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.sofia_propostas_whatsapp WHERE shop_id = pg_temp.id('loja') AND situacao = 'pendente')
    AND NOT EXISTS (SELECT 1 FROM private.sofia_confirmacoes_acao WHERE shop_id = pg_temp.id('loja') AND consumido_em IS NULL),
    'T5: um "sim" ainda marcaria a hora antiga');
  PERFORM pg_temp.confere((SELECT s.timezone = 'America/Sao_Paulo' FROM public.shops s WHERE s.id = pg_temp.id('outra'))
    AND NOT EXISTS (SELECT 1 FROM private.brizu_troca_de_fuso WHERE shop_id = pg_temp.id('outra')), 'T4: a troca chegou a outro estabelecimento');
END $$;

-- T7: cada motivo sozinho; ao sair, a troca volta a ser possível
DO $$
DECLARE v uuid; r jsonb; v_fim timestamptz;
BEGIN
  PERFORM pg_temp.sou('dona');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), now() - interval '10 minutes', now() + interval '20 minutes', 'confirmed', 50)
  RETURNING id, ends_at INTO v, v_fim;
  r := pg_temp.trocar('America/Manaus');
  PERFORM pg_temp.confere(r ->> 'code' = 'EM_ATENDIMENTO' AND (r #>> '{previa,impedimento,tentar_depois}')::timestamptz = v_fim, 'T7: ' || r::text);
  -- encerrado antes da hora ainda ocupa a cadeira
  UPDATE public.appointments SET status = 'completed', starts_at = now() + interval '5 minutes' WHERE id = v;
  PERFORM pg_temp.confere(pg_temp.trocar('America/Manaus') ->> 'code' = 'EM_ATENDIMENTO', 'T7: encerrado antes da hora');
  UPDATE public.appointments SET status = 'confirmed', starts_at = now() + interval '40 minutes', ends_at = now() + interval '70 minutes' WHERE id = v;
  -- em Noronha, daqui a 40 minutos teria sido há 20
  r := pg_temp.trocar('America/Noronha');
  PERFORM pg_temp.confere(r ->> 'code' = 'COMECARIA_NO_PASSADO' AND (r #>> '{previa,impedimento,tentar_depois}')::timestamptz = now() + interval '70 minutes', 'T7: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.previa('America/Manaus') -> 'impedimento' = 'null'::jsonb, 'T7: para Manaus ninguém cai no passado');
  DELETE FROM public.appointments WHERE id = v;
  UPDATE public.outbox_events SET status = 'PROCESSING', lease_expires_at = now() + interval '2 minutes'
   WHERE tenant_id = pg_temp.id('loja') AND payload ->> 'n' = 'cancelou';
  r := pg_temp.trocar('America/Manaus');
  PERFORM pg_temp.confere(r ->> 'code' = 'ENVIO_EM_CURSO', 'T7: ' || r::text);
  UPDATE public.outbox_events SET lease_expires_at = now() - interval '1 minute' WHERE tenant_id = pg_temp.id('loja') AND payload ->> 'n' = 'cancelou';
  PERFORM pg_temp.confere(pg_temp.previa('America/Manaus') -> 'impedimento' = 'null'::jsonb, 'T7: envio parado há tempo segura a troca');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.conferir_em('America/Sao_Paulo');
END $$;

-- T8 e T9
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.sou('dona');
  r := pg_temp.trocar('America/Bahia');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT EXISTS (
    SELECT 1 FROM pg_temp.retrato() d JOIN antes a USING (nome) WHERE (d.ini, d.fim) IS DISTINCT FROM (a.ini, a.fim)), 'T8: ' || r::text);
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '90 days', created_at = now() - interval '200 days' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(NOT private.brizu_loja_aceita_escrita(pg_temp.id('loja')), 'T9: a prova precisa de um estabelecimento sem plano');
  r := pg_temp.trocar('America/Manaus');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T9: sem plano: ' || r::text);
  PERFORM pg_temp.conferir_em('America/Manaus');
  PERFORM pg_temp.confere((pg_temp.trocar('America/Sao_Paulo') ->> 'ok')::boolean, 'T9: a volta sem plano');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() + interval '20 days' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
END $$;

-- T10: nenhum dos 16 fusos tem horário de verão hoje; a conta é a mesma com um que tem. Havana pula de 00:00 para 01:00 em março
DO $$
DECLARE v uuid; p jsonb; v_salto date;
BEGIN
  SELECT d::date INTO STRICT v_salto FROM generate_series(current_date + 1, current_date + 400, interval '1 day') d
   WHERE ((d::date + time '00:30') AT TIME ZONE 'America/Havana') AT TIME ZONE 'America/Havana' <> d::date + time '00:30' LIMIT 1;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), (v_salto + time '00:30') AT TIME ZONE 'America/Sao_Paulo',
          (v_salto + time '01:00') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50) RETURNING id INTO v;
  p := private.brizu_fuso_previa(pg_temp.id('loja'), 'America/Sao_Paulo', 'America/Havana');
  PERFORM pg_temp.confere((p ->> 'mudam_de_hora')::integer = 1 AND p #>> '{mudam_de_hora_lista,0,id}' = v::text
    AND p #>> '{mudam_de_hora_lista,0,antes}' <> p #>> '{mudam_de_hora_lista,0,depois}', 'T10: ' || p::text);
  DELETE FROM public.appointments WHERE id = v;
  SET LOCAL session_replication_role = origin;
END $$;

-- T11: para Noronha tudo chega 1 hora antes. A janela de 2 h vai de 1h30 a 2h30; a de 24 h, de 23h30 a 24h30
DO $$
DECLARE v_lista text; v_regra uuid; v_cedo uuid;
BEGIN
  PERFORM pg_temp.sou('dona');
  -- as trocas das provas acima passam a ser de ontem
  UPDATE private.brizu_troca_de_fuso SET feita_em = now() - interval '1 day' WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointment_reminders (shop_id, name, channel, offset_minutes, template, active)
  VALUES (pg_temp.id('loja'), 'Três horas', 'whatsapp', 180, 'Oi', true) RETURNING id INTO v_regra;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price, notes, reminder_2h_sent_at, created_at)
  SELECT pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), now() + x.em, now() + x.em + interval '5 minutes', 'confirmed', 50, x.n, x.saiu,
         now() - interval '1 day'
    FROM (VALUES ('pulou-2h', interval '2 hours 20 minutes', NULL::timestamptz), ('ja-recebeu-2h', interval '2 hours 10 minutes', now()),
                 ('pulou-24h', interval '24 hours 20 minutes', NULL), ('longe', interval '30 hours', NULL),
                 ('pulou-3h', interval '3 hours 30 minutes', NULL)) x(n, em, saiu);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_lembretes_da_troca() l WHERE l.shop_id = pg_temp.id('loja')
    AND l.appointment_id IN (SELECT id FROM public.appointments WHERE notes LIKE 'pulou%')), 'T11: listou antes da troca');
  PERFORM pg_temp.confere((pg_temp.trocar('America/Noronha') ->> 'ok')::boolean, 'T11: a troca para Noronha');
  SELECT string_agg(a.notes || '=' || l.tipo, ',' ORDER BY a.notes, l.tipo) INTO v_lista
    FROM public.brizu_lembretes_da_troca() l JOIN public.appointments a ON a.id = l.appointment_id WHERE a.notes IS NOT NULL;
  PERFORM pg_temp.confere(v_lista = 'pulou-24h=24h,pulou-2h=2h,pulou-3h=configurado', 'T11: ' || coalesce(v_lista, 'lista vazia'));
  -- enviado, sai da lista
  UPDATE public.appointments SET reminder_2h_sent_at = now() WHERE notes = 'pulou-2h';
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_lembretes_da_troca() l JOIN public.appointments a ON a.id = l.appointment_id
    WHERE a.notes = 'pulou-2h'), 'T11: o lembrete enviado continua na lista');
  -- ao contrário, os horários se afastam: ninguém pula, e quem já recebeu continua marcado
  PERFORM pg_temp.confere((pg_temp.trocar('America/Sao_Paulo') ->> 'ok')::boolean, 'T11: a volta');
  PERFORM pg_temp.confere((SELECT reminder_2h_sent_at IS NOT NULL FROM public.appointments WHERE notes = 'ja-recebeu-2h'), 'T11: perdeu a marca de enviado');
  DELETE FROM public.appointments WHERE notes IN ('pulou-2h', 'ja-recebeu-2h', 'pulou-24h', 'longe', 'pulou-3h');
END $$;

-- T12
DO $$
DECLARE v_id uuid; r jsonb; v_lote uuid;
BEGIN
  IF to_regclass('private.brizu_cancelados_juntos') IS NULL THEN
    RAISE WARNING 'T12 NÃO RODOU: falta a 20261124003467 neste banco';
    RETURN;
  END IF;
  PERFORM pg_temp.sou('dona');
  SET LOCAL session_replication_role = replica;
  -- sozinhos na agenda: só estes são da ficha
  UPDATE public.appointments SET client_id = NULL WHERE shop_id = pg_temp.id('loja');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'), pg_temp.hora(30, '09:00'), pg_temp.hora(30, '09:30'), 'confirmed', 50)
  RETURNING id INTO v_id;
  SET LOCAL session_replication_role = origin;
  -- as trocas das provas acima passam a ser de antes do cancelamento
  UPDATE private.brizu_troca_de_fuso SET feita_em = now() - interval '2 hours' WHERE shop_id = pg_temp.id('loja');
  EXECUTE 'SELECT public.brizu_cancelar_do_numero($1, ARRAY[$2], false)' INTO r USING pg_temp.id('ficha'), v_id;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'T12: cancelar: ' || r::text);
  EXECUTE 'SELECT public.brizu_marcacao_da_ficha($1)' INTO r USING pg_temp.id('ficha');
  v_lote := (r #>> '{volta,lote}')::uuid;
  PERFORM pg_temp.confere(v_lote IS NOT NULL AND NOT (r ->> 'volta_encerrada_pelo_fuso')::boolean, 'T12: antes da troca: ' || r::text);
  PERFORM pg_temp.confere((pg_temp.previa('America/Manaus') ->> 'voltas_encerradas')::integer = 1, 'T12: a prévia não diz quantos');
  PERFORM pg_temp.confere((pg_temp.trocar('America/Manaus') ->> 'ok')::boolean, 'T12: a troca');
  EXECUTE 'SELECT public.brizu_marcacao_da_ficha($1)' INTO r USING pg_temp.id('ficha');
  PERFORM pg_temp.confere(r -> 'volta' = 'null'::jsonb AND (r ->> 'volta_encerrada_pelo_fuso')::boolean, 'T12: depois da troca: ' || r::text);
  EXECUTE 'SELECT public.brizu_marcar_de_novo($1, $2)' INTO r USING pg_temp.id('ficha'), v_lote;
  PERFORM pg_temp.confere((r ->> 'marcados')::integer = 0, 'T12: remarcou na hora antiga: ' || r::text);
END $$;

-- T13
DO $$
DECLARE v_check text; v_escolha text; v_fuso text; n integer := 0;
BEGIN
  PERFORM pg_temp.sou('dona');
  SELECT string_agg(m[1], ',' ORDER BY m[1]) INTO v_check FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), 'America/\w+', 'g') m
   WHERE c.conname = 'shops_fuso_chk';
  SELECT string_agg(m[1], ',' ORDER BY m[1]) INTO v_escolha FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), 'America/\w+', 'g') m
   WHERE c.conname = 'shops_fuso_escolhido_chk';
  PERFORM pg_temp.confere(v_check = v_escolha, 'T13: as duas listas diferem');
  FOREACH v_fuso IN ARRAY string_to_array(v_check, ',') LOOP
    PERFORM pg_temp.previa(v_fuso);
    n := n + 1;
  END LOOP;
  PERFORM pg_temp.confere(n = 16 AND NOT EXISTS (SELECT 1 FROM public.brizu_municipios WHERE fuso <> ALL (string_to_array(v_check, ','))),
    'T13: município com fuso fora da lista');
END $$;
ROLLBACK;
