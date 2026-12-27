-- 3563 e 3564 (item 1.213): horários para resolver e o aviso único. Pela API de verdade, numa transação que DESFAZ tudo.
--   o ATAQUE falha: ninguém fora da equipe que opera a agenda lê a lista ou oferece horário; o sinal pago não é cancelado pela
--     gerência nem pela recepção durante a ausência; a leitura com telefone é só do servidor;
--   três horários da mesma pessoa viram uma linha na fila; a hora nova não sai junto; a ausência não cobra taxa.
-- Só em banco local/de teste: npm run test:db-local
BEGIN;
-- a lista de fusos do Brasil (shops_fuso_chk, 003548) sai só dentro desta transação, que termina em ROLLBACK: o fuso sorteado
-- abaixo, escolhido pela hora de agora, fica fora dela
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- as chaves do estabelecimento 'loja' pela pessoa
CREATE FUNCTION pg_temp.chaves(_quem text, _pausa boolean, _folga boolean, _atende boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT coalesce(r ->> ''code'', (r ->> ''pausa'') || (r ->> ''folga'') || (r ->> ''atende_sem_hora'')) FROM public.brizu_definir_chaves_do_profissional(%L, %L, %L, %L) AS r',
    pg_temp.id('loja'), _pausa, _folga, _atende))
$f$;
-- atender agora: 'ok' ou o código (com os minutos livres)
CREATE FUNCTION pg_temp.atender(_quem text, _agenda text, _servico text, _cliente text, _nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT CASE WHEN (r ->> ''ok'')::boolean THEN ''ok'' ELSE (r ->> ''code'') || coalesce(''/'' || (r ->> ''livres''), '''') END FROM public.brizu_atender_agora(%L, %L, %L, %L) AS r',
    pg_temp.id(_agenda), pg_temp.id(_servico), pg_temp.id(_cliente), _nome))
$f$;
-- bloqueia de agora (+_apos) por _minutos
CREATE FUNCTION pg_temp.bloquear(_quem text, _agenda text, _apos interval, _duracao interval) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT coalesce(r ->> ''code'', ''ok'') FROM public.brizu_bloquear_minha_agenda(%L, %L, %L, ''Pausa'') AS r',
    pg_temp.id(_agenda), date_trunc('minute', now()) + _apos, date_trunc('minute', now()) + _apos + _duracao))
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text),
  pg_temp.chaves(text, boolean, boolean, boolean), pg_temp.atender(text, text, text, text, text),
  pg_temp.bloquear(text, text, interval, interval) TO PUBLIC;

DO $$
DECLARE
  -- um fuso em que agora é meio-dia: "hoje" não depende da hora em que a prova roda
  v_h integer := extract(hour FROM now() AT TIME ZONE 'UTC')::integer;
  v_fuso text := CASE WHEN v_h >= 12 THEN 'Etc/GMT+' || (v_h - 12) ELSE 'Etc/GMT-' || (12 - v_h) END;
  v_loja uuid; v_b uuid; v_x uuid; q text; v_agora timestamptz := date_trunc('minute', now());
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'bia', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-resolver-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona'), ARRAY['barbearia'], 'Prova Resolver', 'prova-resolver-' || pg_temp.id('dona'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona_b'), ARRAY['barbearia'], 'Prova Resolver B', 'prova-resolver-b-' || pg_temp.id('dona_b'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_b;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_b);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('bia'), 'professional'), (v_loja, pg_temp.id('caio'), 'professional'),
    (v_b, pg_temp.id('dona_b'), 'owner') ON CONFLICT DO NOTHING;
  -- 00:00 às 00:00 é o dia inteiro
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '00:00', false FROM generate_series(0, 6) AS d;
  FOREACH q IN ARRAY ARRAY['bia', 'caio'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active, commission_pct)
    VALUES (v_loja, q, pg_temp.id(q), true, 40) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
  END LOOP;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Corte', 50, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('corte', v_x);
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Só do Caio', 50, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('do_caio', v_x);
  -- a Bia tem preço e duração próprios
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), 70, 40);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, pg_temp.id('agenda_caio'), pg_temp.id('do_caio'));
  FOREACH q IN ARRAY ARRAY['ana', 'zeca'] LOOP
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, q, '119' || lpad((abs(hashtext(q)) % 100000000)::text, 8, '0')) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (q, v_x);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_b, 'De outra', '11955551111') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('de_outra', v_x);
  -- a Ana já foi atendida pela Bia
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'), v_agora - interval '10 days', v_agora - interval '10 days' + interval '40 minutes', 'completed', 70);
  -- quem saiu da equipe: a ficha dele continua ligada à conta e com atendimento, o vínculo não
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'ex', pg_temp.id('ex'), true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('agenda_ex', v_x);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_x, pg_temp.id('corte'), pg_temp.id('zeca'), v_agora + interval '2 days', v_agora + interval '2 days 30 minutes', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;
END $$;

-- três horários da Ana com a Bia amanhã; o Caio faz o mesmo serviço
SET LOCAL session_replication_role = replica;
INSERT INTO public.professional_services (shop_id, professional_id, service_id)
VALUES (pg_temp.id('loja'), pg_temp.id('agenda_caio'), pg_temp.id('corte'));
INSERT INTO ids VALUES ('h1', gen_random_uuid()), ('h2', gen_random_uuid()), ('h3', gen_random_uuid()), ('aus', gen_random_uuid());
-- com os gatilhos ligados: a oferta de novo horário parte do evento do atendimento
SET LOCAL session_replication_role = origin;
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT pg_temp.id(x.nome), pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'),
       date_trunc('minute', now()) + x.em, date_trunc('minute', now()) + x.em + interval '40 minutes', 'confirmed', 70
  FROM (VALUES ('h1', interval '24 hours'), ('h2', interval '25 hours'), ('h3', interval '26 hours')) AS x(nome, em);
SET LOCAL session_replication_role = replica;
INSERT INTO public.barber_schedule_blocks (id, shop_id, professional_id, starts_at, ends_at, title)
VALUES (pg_temp.id('aus'), pg_temp.id('loja'), pg_temp.id('agenda_bia'), now(), now() + interval '2 days', 'Ausente');
INSERT INTO private.brizu_ausencias (id, shop_id, professional_id, tipo, inicio, fim, situacao, bloqueio_id)
VALUES (pg_temp.id('aus'), pg_temp.id('loja'), pg_temp.id('agenda_bia'), 'folga', now(), now() + interval '2 days', 'ativa', pg_temp.id('aus'));
INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, status, provider, method)
VALUES (pg_temp.id('loja'), pg_temp.id('h3'), 2000, 'PAID', 'STRIPE', 'CARD');
SET LOCAL session_replication_role = origin;

-- o atendimento, o histórico dele e os avisos na fila
CREATE FUNCTION pg_temp.tudo_do_h1() RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT jsonb_build_array(to_jsonb(a), (SELECT count(*) FROM public.appointment_status_history h WHERE h.appointment_id = a.id),
                           (SELECT count(*) FROM public.domain_events), (SELECT count(*) FROM public.outbox_events))
    FROM public.appointments a WHERE a.id = (SELECT i.id FROM ids i WHERE i.nome = 'h1')
$f$;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE q text; r text; v jsonb; v_lista text; v_cancela text;
BEGIN
  v_lista := format('SELECT public.brizu_horarios_da_ausencia(%L)::text', pg_temp.id('aus'));
  FOREACH q IN ARRAY ARRAY['bia', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    v := pg_temp.como(q, v_lista)::jsonb;
    PERFORM pg_temp.confere(v ->> 'code' = 'NAO_ENCONTRADO', q || ' leu a lista: ' || v::text);
    r := pg_temp.como(q, format('SELECT public.brizu_oferecer_novo_horario(%L) ->> ''code''', pg_temp.id('h2')));
    PERFORM pg_temp.confere(r = 'NAO_ENCONTRADO', q || ' ofereceu horário: ' || coalesce(r, 'nada'));
  END LOOP;
  v := pg_temp.como('recepcao', v_lista)::jsonb;
  PERFORM pg_temp.confere(jsonb_array_length(v -> 'horarios') = 3, 'a lista não tem os três: ' || v::text);
  PERFORM pg_temp.confere(v -> 'horarios' -> 2 ->> 'sinal' = 'pago' AND v -> 'horarios' -> 0 ->> 'sinal' IS NULL, 'sinal errado: ' || v::text);
  PERFORM pg_temp.confere(v -> 'horarios' -> 0 -> 'para' -> 0 ->> 'nome' = 'caio', 'o Caio não apareceu: ' || v::text);

  v_cancela := format('SELECT error FROM public.cancel_appointment(%L)', pg_temp.id('h3'));
  FOREACH q IN ARRAY ARRAY['gerente', 'recepcao', 'admin'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(q, v_cancela) = 'signal_owner_only', q || ' cancelou com sinal pago');
  END LOOP;

  -- o Caio cobra outro valor e leva outro tempo: sem a escolha da equipe, o banco recusa e nada é gravado (003443)
  v := pg_temp.tudo_do_h1();
  r := pg_temp.como('recepcao', format('SELECT public.brizu_mover_atendimento(%L, %L, %L)::text',
    pg_temp.id('h1'), pg_temp.id('agenda_caio'), date_trunc('minute', now()) + interval '24 hours'));
  PERFORM pg_temp.confere(r::jsonb ->> 'code' = 'VALOR_DIFERENTE', 'passou sem perguntar o valor: ' || coalesce(r, 'nada'));
  PERFORM pg_temp.confere(v = pg_temp.tudo_do_h1(), 'a recusa gravou alguma coisa');
  r := pg_temp.como('recepcao', format('SELECT public.brizu_mover_atendimento(%L, %L, %L, true, true, ''manter'', %L) ->> ''ok''',
    pg_temp.id('h1'), pg_temp.id('agenda_caio'), date_trunc('minute', now()) + interval '24 hours', r::jsonb -> 'troca'));
  PERFORM pg_temp.confere(r = 'true', 'não passou para o Caio: ' || coalesce(r, 'nada'));
  r := pg_temp.como('recepcao', format('SELECT ok::text FROM public.cancel_appointment(%L)', pg_temp.id('h2')));
  PERFORM pg_temp.confere(r = 'true', 'não cancelou');
  r := pg_temp.como('recepcao', format('SELECT public.brizu_oferecer_novo_horario(%L) ->> ''ok''', pg_temp.id('h3')));
  PERFORM pg_temp.confere(r = 'true', 'não ofereceu: ' || coalesce(r, 'nada'));
  r := pg_temp.como('dona', format('SELECT public.brizu_aviso_ao_cliente_da_ausencia(%L, ARRAY[%L]::uuid[])::text',
    pg_temp.id('aus'), pg_temp.id('h1')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'a leitura com telefone abriu para a sessão: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;

DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND min(jsonb_array_length(o.payload -> 'horarios')) = 3
    FROM public.outbox_events AS o WHERE o.channel = 'ausencia' AND o.tenant_id = pg_temp.id('loja')), 'não saiu um aviso só com os três');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.outbox_events AS o
    WHERE o.channel = 'whatsapp' AND o.aggregate_id = pg_temp.id('h2') AND o.status = 'PENDING'), 'o cancelamento avisou em dobro');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.outbox_events AS o
    WHERE o.channel = 'hora_nova' AND o.tenant_id = pg_temp.id('loja')), 'a hora nova saiu junto');
  PERFORM pg_temp.confere((SELECT e.source = 'ausencia' AND e.aggregate_type = 'brizu_aviso_de_ausencia' FROM public.outbox_events AS o
    JOIN public.domain_events AS e ON e.id = o.event_id
    WHERE o.channel = 'ausencia' AND o.tenant_id = pg_temp.id('loja')), 'o aviso não tem evento próprio');
  PERFORM pg_temp.confere(private.brizu_movido_pelo_atraso(pg_temp.id('h3')), 'quem ainda espera pagaria taxa');
  PERFORM pg_temp.confere(private.brizu_movido_pelo_atraso(pg_temp.id('h1')), 'quem foi passado para outro pagaria taxa');
END $$;

ROLLBACK;
