-- Quem fez e quem já foi avisado (1.273, migrações 20261124003534 e 20261124003536).
--   A. o evento guarda a pessoa: no painel (o servidor em nome dela), na sessão, na série e no suporte da plataforma;
--      pelo site fica vazio; anotar nunca impede o agendamento, e a exclusão da conta esvazia;
--   B. a equipe só é avisada do horário que vale: a reserva à espera do pagamento fica calada até confirmar ou ser
--      solta, e cai calada; uma versão espera a anterior, mas não para sempre;
--   C. cada conta recebe cada evento uma vez: só quem falhou com certeza volta;
--   D. o registro sai com 90 dias, e com a conta;
--   E. nada disso é da API.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) SELECT unnest(ARRAY['dona', 'recepcao', 'suporte', 'sai', 'loja', 'ana', 'corte', 'cliente']);
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _nome $f$;
GRANT SELECT ON ids TO PUBLIC;
-- cada horário da prova uma hora depois do outro, daqui a três dias
CREATE TEMP SEQUENCE hora;
CREATE FUNCTION pg_temp.proxima() RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 3 + make_interval(hours => nextval('hora')::int)) AT TIME ZONE 'America/Sao_Paulo'
$f$;
CREATE FUNCTION pg_temp.reserva(_ate timestamptz, _status text DEFAULT 'pending') RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid; v_h timestamptz := pg_temp.proxima();
BEGIN
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, payment_hold_until)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('corte'), pg_temp.id('cliente'), v_h, v_h + interval '30 minutes',
          _status::public.appointment_status, 50, _ate)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
-- o último evento do horário, e o que a fila faz com o push dele
CREATE FUNCTION pg_temp.ultimo(_ap uuid) RETURNS uuid LANGUAGE sql AS $f$
  SELECT id FROM public.domain_events WHERE aggregate_type = 'appointment' AND aggregate_id = _ap ORDER BY version DESC LIMIT 1
$f$;
CREATE FUNCTION pg_temp.autor(_ap uuid) RETURNS uuid LANGUAGE sql AS $f$
  SELECT autor FROM public.domain_events WHERE id = pg_temp.ultimo(_ap)
$f$;
CREATE FUNCTION pg_temp.entregue(_evento uuid) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.outbox_events SET status = 'DELIVERED' WHERE event_id = _evento AND channel = 'push'
$f$;
CREATE FUNCTION pg_temp.na_fila(_evento uuid) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.outbox_events WHERE event_id = _evento AND channel = 'push' AND status = 'PENDING'
$f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, 'prova-1273-' || nome || '@teste.invalid' FROM ids WHERE nome IN ('dona', 'recepcao', 'suporte', 'sai');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('suporte'), 'super_admin');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled)
  VALUES (ARRAY['barbearia'], pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 1273', 'prova-1273-' || pg_temp.id('loja'), 'America/Sao_Paulo', now() + interval '20 days', true);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) SELECT pg_temp.id('loja'), d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active) VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 50, 30, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('corte'));
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (pg_temp.id('cliente'), pg_temp.id('loja'), 'Eva', '61900001273');
  SET LOCAL session_replication_role = origin;
END $$;

-- ===== A. quem fez
DO $$
DECLARE r record; j jsonb; h timestamptz; v_ap uuid; v_quem text;
BEGIN
  -- o painel: o servidor agenda em nome da pessoa, e o retorno não muda
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOREACH v_quem IN ARRAY ARRAY['recepcao', 'suporte'] LOOP
    h := pg_temp.proxima();
    SET LOCAL ROLE service_role;
    SELECT * INTO r FROM public.book_appointment_admin_authorized(pg_temp.id(v_quem), pg_temp.id('loja'), pg_temp.id('ana'),
      pg_temp.id('corte'), pg_temp.id('cliente'), h, h + interval '30 minutes', 50, NULL, true, true);
    RESET ROLE;
    PERFORM pg_temp.confere(r.ok AND r.error IS NULL AND pg_temp.autor(r.appointment_id) = pg_temp.id(v_quem),
      'criado pelo painel por ' || v_quem || ', veio ' || r::text);
    IF v_quem = 'recepcao' THEN v_ap := r.appointment_id; END IF;
  END LOOP;
  -- recusado: o retorno continua uma linha, sem horário
  SET LOCAL ROLE service_role;
  SELECT * INTO r FROM public.book_appointment_admin_authorized(pg_temp.id('recepcao'), pg_temp.id('loja'), pg_temp.id('ana'),
    pg_temp.id('corte'), pg_temp.id('cliente'), h, h - interval '30 minutes', 50, NULL, true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok IS FALSE AND r.error IS NOT NULL, 'recusa do painel, veio ' || coalesce(r::text, 'nada'));

  -- a sessão da própria pessoa: remarcar, cancelar e repetir
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  h := pg_temp.proxima();
  SET LOCAL ROLE authenticated;
  j := public.brizu_mover_atendimento(v_ap, pg_temp.id('ana'), h, true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((j ->> 'ok')::boolean AND pg_temp.autor(v_ap) = pg_temp.id('dona'), 'remarcado pela dona, veio ' || j::text);
  SET LOCAL ROLE authenticated;
  j := public.brizu_criar_recorrencia(v_ap, 'WEEKLY', 2);
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT bool_and(autor = pg_temp.id('dona')) AND count(*) >= 2 FROM public.domain_events
    WHERE tenant_id = pg_temp.id('loja') AND (event_type = 'APPOINTMENT_SERIES_CREATED' OR aggregate_id IN
      (SELECT id FROM public.appointments WHERE shop_id = pg_temp.id('loja') AND starts_at > h + interval '1 day'))),
    'a série e cada repetição: autor a dona, veio ' || j::text);

  -- o site (servidor, sem pessoa)
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_ap := pg_temp.reserva(NULL);
  PERFORM pg_temp.confere(pg_temp.autor(v_ap) IS NULL, 'pelo site: sem autor');
  -- conta que não existe: engolido, e segue sem autor
  PERFORM private.brizu_anotar_autor(pg_temp.ultimo(v_ap), gen_random_uuid());
  PERFORM pg_temp.confere(pg_temp.autor(v_ap) IS NULL, 'conta inexistente não vira autor');
  -- a conta sai: o autor também; quem já está anotado não é trocado
  PERFORM private.brizu_anotar_autor(pg_temp.ultimo(v_ap), pg_temp.id('sai'));
  PERFORM private.brizu_anotar_autor(pg_temp.ultimo(v_ap), pg_temp.id('dona'));
  PERFORM pg_temp.confere(pg_temp.autor(v_ap) = pg_temp.id('sai'), 'o autor anotado fica');
  PERFORM public.brizu_reservar_avisos(pg_temp.ultimo(v_ap), ARRAY[pg_temp.id('sai')]);
  DELETE FROM auth.users WHERE id = pg_temp.id('sai');
  PERFORM pg_temp.confere(pg_temp.autor(v_ap) IS NULL
    AND NOT EXISTS (SELECT 1 FROM private.brizu_avisos_enviados WHERE conta = pg_temp.id('sai')), 'conta excluída: some do evento e do registro');
END $$;

-- anotar falha: o agendamento acontece mesmo assim
CREATE FUNCTION pg_temp.quebra() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'prova'; END $f$;
CREATE TRIGGER prova_quebra BEFORE UPDATE ON public.domain_events FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
DO $$
DECLARE r record; h timestamptz := pg_temp.proxima();
BEGIN
  SET LOCAL ROLE service_role;
  SELECT * INTO r FROM public.book_appointment_admin_authorized(pg_temp.id('recepcao'), pg_temp.id('loja'), pg_temp.id('ana'),
    pg_temp.id('corte'), pg_temp.id('cliente'), h, h + interval '30 minutes', 50, NULL, true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok AND pg_temp.autor(r.appointment_id) IS NULL, 'sem poder anotar, agenda e fica sem autor, veio ' || r::text);
END $$;
DROP TRIGGER prova_quebra ON public.domain_events;

-- ===== B. o que a equipe fica sabendo
DO $$
DECLARE a uuid; e1 uuid; e2 uuid; v text;
BEGIN
  -- horário comum: anuncia, e a repetição do mesmo evento continua sendo o anúncio
  a := pg_temp.reserva(NULL); e1 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e1) = 'agora' AND public.brizu_anunciar_horario(e1) = 'agora', 'horário comum: agora');
  -- a versão seguinte espera a anterior sair da fila; o limite é de 10 minutos
  UPDATE public.appointments SET status = 'canceled' WHERE id = a; e2 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'espera', 'o cancelamento espera o criado');
  UPDATE public.domain_events SET created_at = now() - interval '11 minutes' WHERE id = e2;
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'ja', 'mas não para sempre');
  PERFORM pg_temp.entregue(e1);
  UPDATE public.domain_events SET created_at = now() WHERE id = e2;
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'ja', 'cancelado de horário anunciado: avisa');

  -- reserva: calada; confirmada pelo pagamento, é o novo
  a := pg_temp.reserva(now() + interval '30 minutes'); e1 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e1) = 'calado', 'reserva: calada');
  PERFORM pg_temp.entregue(e1);
  PERFORM public.brizu_confirmar_agendamento_pago(a); e2 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(e2 <> e1 AND public.brizu_anunciar_horario(e2) = 'agora', 'paga: agora');
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e1) = 'ja', 'o criado atrasado não anuncia outra vez');

  -- reserva que caiu sem pagar, mesmo com o cancelamento chegando antes do criado
  a := pg_temp.reserva(now() - interval '1 minute'); e1 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(public.brizu_liberar_reserva_vencida(a) = 'liberado', 'a varredura libera'); e2 := pg_temp.ultimo(a);
  UPDATE public.domain_events SET created_at = now() - interval '11 minutes' WHERE id = e2;
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'calado' AND public.brizu_anunciar_horario(e1) = 'calado', 'caiu sem pagar: calado');

  -- reserva solta (a cobrança não pôde ser criada): o aviso volta à fila uma vez, pelo evento mais recente
  a := pg_temp.reserva(now() + interval '30 minutes'); e1 := pg_temp.ultimo(a);
  PERFORM public.brizu_anunciar_horario(e1); PERFORM pg_temp.entregue(e1);
  UPDATE public.appointments SET notes = 'mudou' WHERE id = a; e2 := pg_temp.ultimo(a);
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'calado', 'mudança na reserva: calada'); PERFORM pg_temp.entregue(e2);
  v := public.brizu_soltar_reserva_sem_cobranca(a, pg_temp.id('loja'), pg_temp.id('cliente'));
  PERFORM pg_temp.confere(v = 'solta' AND pg_temp.na_fila(e2) = 1 AND pg_temp.na_fila(e1) = 0, 'solta: o último evento volta à fila, veio ' || v);
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(e2) = 'agora', 'solta: agora');
  -- a mesma coisa quando só existe o "criado", que já saiu da fila
  a := pg_temp.reserva(now() + interval '30 minutes'); e1 := pg_temp.ultimo(a);
  PERFORM public.brizu_anunciar_horario(e1); PERFORM pg_temp.entregue(e1);
  v := public.brizu_soltar_reserva_sem_cobranca(a, pg_temp.id('loja'), pg_temp.id('cliente'));
  PERFORM pg_temp.confere(v = 'solta' AND pg_temp.na_fila(e1) = 1 AND public.brizu_anunciar_horario(e1) = 'agora', 'solta só com o criado, veio ' || v);
  -- solta antes de a fila tratar o criado: ele mesmo anuncia, sem linha a mais
  a := pg_temp.reserva(now() + interval '30 minutes'); e1 := pg_temp.ultimo(a);
  PERFORM public.brizu_soltar_reserva_sem_cobranca(a, pg_temp.id('loja'), pg_temp.id('cliente'));
  PERFORM pg_temp.confere(pg_temp.na_fila(e1) = 1 AND public.brizu_anunciar_horario(e1) = 'agora', 'solta antes da fila');

  -- o criado esgotou as tentativas sem anunciar: a mudança seguinte é o novo
  a := pg_temp.reserva(NULL); e1 := pg_temp.ultimo(a);
  UPDATE public.outbox_events SET status = 'DEAD_LETTER' WHERE event_id = e1 AND channel = 'push';
  UPDATE public.appointments SET status = 'confirmed' WHERE id = a;
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(pg_temp.ultimo(a)) = 'agora', 'criado que não saiu: a mudança anuncia');

  -- horário de antes desta versão: sem linha, a equipe já conhece
  a := pg_temp.reserva(NULL, 'confirmed'); PERFORM pg_temp.entregue(pg_temp.ultimo(a));
  UPDATE public.appointments SET status = 'canceled' WHERE id = a;
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(pg_temp.ultimo(a)) = 'ja', 'horário antigo cancelado: avisa');
  PERFORM pg_temp.confere(public.brizu_anunciar_horario(gen_random_uuid()) = 'calado', 'evento que não existe: ninguém');
END $$;

-- ===== C. uma vez para cada conta
DO $$
DECLARE e uuid := pg_temp.ultimo(pg_temp.reserva(NULL)); d uuid := pg_temp.id('dona'); r uuid := pg_temp.id('recepcao'); s uuid := pg_temp.id('suporte');
BEGIN
  PERFORM pg_temp.confere(ARRAY(SELECT unnest(public.brizu_reservar_avisos(e, ARRAY[d, r, s, gen_random_uuid()])) ORDER BY 1)
    = ARRAY(SELECT unnest(ARRAY[d, r, s]) ORDER BY 1), 'reserva só as três contas que existem');
  -- em outro comando: o mesmo SELECT não enxerga o que a função acabou de gravar
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_avisos_enviados WHERE evento_id = e) = 3, 'três contas; a que não existe fica fora');
  PERFORM pg_temp.confere(public.brizu_reservar_avisos(e, ARRAY[d, r, s]) = '{}', 'enquanto envia, ninguém pega de novo');
  PERFORM public.brizu_anotar_avisos(e, jsonb_build_object(d, 'enviado', r, 'falhou', s, 'incerto'));
  PERFORM pg_temp.confere(public.brizu_reservar_avisos(e, ARRAY[d, r, s]) = ARRAY[r], 'só quem falhou volta');
  PERFORM public.brizu_anotar_avisos(e, jsonb_build_object(d, 'falhou', r, 'enviado'));
  PERFORM pg_temp.confere(public.brizu_reservar_avisos(e, ARRAY[d, r, s]) = '{}', 'quem já recebeu não vira falha');
END $$;

-- ===== D. o descarte
DO $$
DECLARE e uuid := pg_temp.ultimo(pg_temp.reserva(NULL)); j jsonb;
BEGIN
  INSERT INTO private.brizu_avisos_enviados (evento_id, conta, situacao, criado_em) VALUES
    (e, pg_temp.id('dona'), 'enviado', now() - interval '91 days'), (e, pg_temp.id('recepcao'), 'enviado', now() - interval '89 days');
  j := private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(NOT (j -> 'falhas') ? 'private.brizu_avisos_enviados'
    AND ARRAY(SELECT conta FROM private.brizu_avisos_enviados WHERE evento_id = e) = ARRAY[pg_temp.id('recepcao')], 'sai com 90 dias, veio ' || j::text);
END $$;

-- ===== E. só o servidor
DO $$
DECLARE p text; f text;
BEGIN
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege(p, 'private.brizu_avisos_enviados', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_table_privilege(p, 'private.brizu_anuncios_a_equipe', 'SELECT, INSERT, UPDATE, DELETE')
      AND NOT has_function_privilege(p, 'private.brizu_anotar_autor(uuid, uuid)', 'EXECUTE'), p || ' não lê nem grava, e não escolhe o autor');
    FOREACH f IN ARRAY ARRAY['brizu_anunciar_horario(uuid)', 'brizu_reservar_avisos(uuid, uuid[])', 'brizu_anotar_avisos(uuid, jsonb)'] LOOP
      PERFORM pg_temp.confere(has_function_privilege(p, 'public.' || f, 'EXECUTE') = (p = 'service_role'), p || ' em ' || f);
    END LOOP;
  END LOOP;
END $$;

ROLLBACK;
