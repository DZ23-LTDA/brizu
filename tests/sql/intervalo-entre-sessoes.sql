-- Intervalo mínimo entre sessões do mesmo pacote (migração 20261124003702, item 1.702).
--   1. a equipe que marca com pacote é avisada e nada é gasto sem a confirmação; profissional, estranho, outra dona,
--      cliente e anônimo não marcam, e ninguém chama a conta direto;
--   2. cancelamento e falta não contam; a baixa de balcão conta; pacote sem número não tem regra;
--   3. o cliente que remarca cedo demais (conta ou link) é recusado com a primeira data possível; no mesmo dia, segue;
--   4. mover pela agenda avisa quem pode mover, com as mesmas datas, e só grava confirmando; "Marcar de novo" devolve a
--      sessão sem perguntar outra vez.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda um SQL que devolve jsonb como a pessoa (ou anônimo); recusa de privilégio vira {"erro": ...}
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := jsonb_build_object('erro', SQLSTATE);
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.hora(_mais int, _h text) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT (((now() AT TIME ZONE 'America/Sao_Paulo')::date + _mais) + _h::time) AT TIME ZONE 'America/Sao_Paulo'
$f$;
CREATE FUNCTION pg_temp.dia(_mais int) RETURNS text LANGUAGE sql AS $f$
  SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + _mais)::text
$f$;
CREATE FUNCTION pg_temp.marcar(_quem text, _pacote text, _mais int, _h text, _confirma boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT public.brizu_agendar_com_pacote(%L, %L, %L, %L, %L, %L, %L, true, true, %L)',
    pg_temp.id('loja'), pg_temp.id('bia'), pg_temp.id('corte'), pg_temp.id('ana'),
    pg_temp.hora(_mais, _h), pg_temp.hora(_mais, _h) + interval '30 minutes', pg_temp.id(_pacote), _confirma))
$f$;
CREATE FUNCTION pg_temp.remarcar(_quem text, _agendamento uuid, _mais int, _h text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT to_jsonb(t) FROM public.reschedule_appointment_authorized(%L, %L) AS t',
                                    _agendamento, pg_temp.hora(_mais, _h)))
$f$;
CREATE FUNCTION pg_temp.mover(_quem text, _agendamento uuid, _mais int, _h text, _confirma boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_mover_atendimento(%L, %L, %L, _confirmar_intervalo => %L)',
                                    _agendamento, pg_temp.id('bia'), pg_temp.hora(_mais, _h), _confirma))
$f$;
CREATE FUNCTION pg_temp.gastas(_pacote text) RETURNS int LANGUAGE sql AS $f$
  SELECT sessions_used FROM public.client_packages WHERE id = pg_temp.id(_pacote)
$f$;

DO $$
DECLARE
  v_loja uuid; v_x uuid; v_pacote uuid; q text; c record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'dona_b', 'cliente', 'estranho'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-intervalo-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Intervalo', 'prova-intervalo-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '08:00', '20:00', false FROM generate_series(0, 6) AS d
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = '08:00', closes_at = '20:00', closed = false, break_start = NULL, break_end = NULL;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Bia', pg_temp.id('prof'), true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('bia', v_x);
  INSERT INTO public.services (shop_id, name, duration_minutes, active) VALUES (v_loja, 'Corte', 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('corte', v_x);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, pg_temp.id('bia'), v_x);
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Ana', '11933330003', pg_temp.id('cliente')) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ana', v_x);
  FOR c IN SELECT * FROM (VALUES ('com_regra', 10), ('sem_regra', NULL::int), ('balcao', 10)) AS t(nome, minimo) LOOP
    INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids, intervalo_minimo_dias)
    VALUES (v_loja, 'Pacote ' || c.nome, 10, ARRAY[pg_temp.id('corte')], c.minimo) RETURNING id INTO v_pacote;
    INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions)
    VALUES (v_loja, pg_temp.id('ana'), v_pacote, 10) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (c.nome, v_x);
  END LOOP;
  -- baixa de balcão hoje, sem agendamento
  INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, pedido_id)
  VALUES (pg_temp.id('balcao'), 1, gen_random_uuid());
  SET LOCAL session_replication_role = origin;
END $$;

-- só o pacote com regra fica ativo, para a Sofia escolher ele; a sessão vizinha é a de _vizinha
CREATE FUNCTION pg_temp.sofia(_vizinha uuid) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_msg uuid; v_conversa uuid; v_dia date; v_antes int; v_erro text;
BEGIN
  SELECT (starts_at AT TIME ZONE 'America/Sao_Paulo')::date INTO v_dia FROM public.appointments WHERE id = _vizinha;
  UPDATE public.client_packages SET status = 'depleted'
   WHERE client_id = pg_temp.id('ana') AND id <> pg_temp.id('com_regra');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (pg_temp.id('loja'), '11933330003')
  RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conversa, pg_temp.id('loja'), 'inbound', 'pode marcar') RETURNING id INTO v_msg;
  SET LOCAL session_replication_role = origin;
  SELECT count(*) INTO v_antes FROM public.appointments WHERE shop_id = pg_temp.id('loja');
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    PERFORM public.sofia_reservar_por_mensagem(v_msg, gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('bia'),
      pg_temp.id('corte'), pg_temp.id('ana'),
      ((v_dia + 1) + time '16:00') AT TIME ZONE 'America/Sao_Paulo',
      ((v_dia + 1) + time '16:30') AT TIME ZONE 'America/Sao_Paulo', 0);
  EXCEPTION WHEN raise_exception THEN
    v_erro := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere(v_erro = 'intervalo_sessoes:' || (v_dia + 10)::text, 'a Sofia marcou cedo demais: ' || coalesce(v_erro, 'marcou'));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.appointments WHERE shop_id = pg_temp.id('loja')) = v_antes,
    'a recusa da Sofia deixou atendimento');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem WHERE message_id = v_msg),
    'a recusa da Sofia deixou marcador');
END $f$;

DO $$
DECLARE
  q text; p text; r jsonb; v_primeira uuid; v_segunda uuid; v_vivas int; v_ids uuid[];
BEGIN
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege(p,
      'private.brizu_conflito_de_intervalo(uuid,timestamptz,uuid)', 'EXECUTE'), p || ' chama a conta direto');
  END LOOP;

  r := pg_temp.marcar('dona', 'com_regra', 5, '10:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a primeira sessão foi recusada: ' || r::text);
  v_primeira := (r ->> 'appointment_id')::uuid;

  -- 1) a equipe é avisada, com a sessão vizinha e a primeira data livre; nada é gasto
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    r := pg_temp.marcar(q, 'com_regra', 8, '11:00');
    PERFORM pg_temp.confere(r ->> 'code' = 'INTERVALO_SESSOES' AND r ->> 'sessao' = pg_temp.dia(5)
      AND r ->> 'primeira_data' = pg_temp.dia(15), q || ' não foi avisado: ' || r::text);
  END LOOP;
  -- a sessão de antes também conta
  PERFORM pg_temp.confere(pg_temp.marcar('dona', 'com_regra', 2, '11:00') ->> 'code' = 'INTERVALO_SESSOES', 'não olhou a sessão seguinte');
  FOREACH q IN ARRAY ARRAY['prof', 'cliente', 'dona_b', 'estranho'] LOOP
    r := pg_temp.marcar(q, 'com_regra', 8, '11:00', true);
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_AUTORIZADO', q || ' marcou: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.marcar('anonimo', 'com_regra', 8, '11:00', true) ->> 'erro' = '42501', 'anônimo marcou');
  PERFORM pg_temp.confere(pg_temp.gastas('com_regra') = 1, 'aviso gastou sessão: ' || pg_temp.gastas('com_regra'));

  r := pg_temp.marcar('recepcao', 'com_regra', 8, '11:00', true);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'confirmada e recusada: ' || r::text);
  -- 2) cancelada e falta não contam
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'canceled' WHERE id = (r ->> 'appointment_id')::uuid;
  SET LOCAL session_replication_role = origin;
  r := pg_temp.marcar('dona', 'com_regra', 15, '10:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'cancelada contou como sessão: ' || r::text);
  v_segunda := (r ->> 'appointment_id')::uuid;

  r := pg_temp.marcar('dona', 'sem_regra', 6, '12:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'pacote sem número teve regra: ' || r::text);
  r := pg_temp.marcar('dona', 'sem_regra', 7, '12:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'pacote sem número teve regra: ' || r::text);
  r := pg_temp.marcar('dona', 'balcao', 3, '13:00');
  PERFORM pg_temp.confere(r ->> 'sessao' = pg_temp.dia(0) AND r ->> 'primeira_data' = pg_temp.dia(10),
    'a baixa de balcão não contou: ' || r::text);

  -- a Sofia marcando por mensagem com o pacote: a mesma recusa, sem deixar atendimento nem marcador
  PERFORM pg_temp.sofia(v_segunda);

  -- 3) o cliente remarcando
  r := pg_temp.remarcar('cliente', v_segunda, 9, '10:00');
  PERFORM pg_temp.confere(r ->> 'error' = 'intervalo_sessoes:' || pg_temp.dia(15), 'remarcou cedo demais: ' || r::text);
  r := pg_temp.remarcar('cliente', v_segunda, 15, '15:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'mesmo dia recusado: ' || r::text);
  r := pg_temp.remarcar('cliente', v_segunda, 25, '10:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'data que respeita foi recusada: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.remarcar('estranho', v_primeira, 40, '10:00') ->> 'error' = 'not_authorized', 'estranho remarcou');
  -- pelo link, que também é o caminho da Sofia do WhatsApp
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id, criado_em) VALUES (decode(repeat('cd', 32), 'hex'), v_segunda, now());
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.confere(public.brizu_link_remarcar(repeat('cd', 32), pg_temp.hora(9, '10:00')) = 'intervalo_sessoes:' || pg_temp.dia(15), 'o link remarcou cedo demais');
  SELECT to_jsonb(t) INTO r FROM public.reschedule_appointment_safe(v_segunda, pg_temp.id('bia'), pg_temp.hora(9, '10:00'), pg_temp.hora(9, '10:30')) AS t;
  PERFORM pg_temp.confere(r ->> 'error' = 'intervalo_sessoes:' || pg_temp.dia(15), 'o servidor remarcou cedo demais: ' || r::text);
  PERFORM set_config('request.jwt.claims', '', true);

  -- 4) a equipe movendo na agenda. O profissional não move (é de quem opera a agenda)
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    r := pg_temp.mover(q, v_segunda, 9, '10:00');
    PERFORM pg_temp.confere(r ->> 'code' = 'INTERVALO_SESSOES' AND r ->> 'sessao' = pg_temp.dia(5)
      AND r ->> 'primeira_data' = pg_temp.dia(15), q || ' moveu sem aviso: ' || r::text);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['prof', 'cliente', 'dona_b', 'estranho'] LOOP
    r := pg_temp.mover(q, v_segunda, 9, '10:00', true);
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', q || ' moveu: ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.mover('anonimo', v_segunda, 9, '10:00', true) ->> 'erro' = '42501', 'anônimo moveu');
  r := pg_temp.mover('recepcao', v_segunda, 25, '16:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'mudar a hora no mesmo dia pediu confirmação: ' || r::text);
  r := pg_temp.mover('recepcao', v_segunda, 9, '10:00', true);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'movimento confirmado e recusado: ' || r::text);

  PERFORM pg_temp.mover('dona', v_segunda, 25, '10:00', true);

  -- falta também não conta
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'no_show' WHERE id = v_primeira;
  SET LOCAL session_replication_role = origin;
  r := pg_temp.remarcar('cliente', v_segunda, 9, '10:00');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'falta contou como sessão: ' || r::text);

  -- a equipe confirmou duas perto (dias 9 e 12); cancelar tudo e marcar de novo devolve as duas
  r := pg_temp.marcar('dona', 'com_regra', 12, '10:00', true);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'preparo: ' || r::text);
  SELECT count(*), array_agg(id) INTO v_vivas, v_ids FROM public.appointments WHERE client_id = pg_temp.id('ana') AND status IN ('pending', 'confirmed');
  r := pg_temp.como('dona', format('SELECT public.brizu_cancelar_do_numero(%L, %L, false)', pg_temp.id('ana'), v_ids));
  PERFORM pg_temp.confere((r ->> 'cancelados')::int = v_vivas, 'cancelar os futuros: ' || r::text);
  r := pg_temp.como('dona', format('SELECT public.brizu_marcar_de_novo(%L, %L)', pg_temp.id('ana'),
    (SELECT DISTINCT c.lote FROM private.brizu_cancelados_juntos AS c WHERE c.appointment_id = ANY (v_ids))));
  PERFORM pg_temp.confere((r ->> 'marcados')::int = v_vivas AND r -> 'falhas' = '[]', 'marcar de novo perdeu sessão: ' || r::text);
END $$;

SELECT 'ok: intervalo entre sessões' AS resultado;
ROLLBACK;
