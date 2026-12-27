-- A reserva da Sofia com pacote liga o atendimento ao pacote, e o cancelamento
-- devolve a sessão (migração 20261124003147). Ciclo inteiro pela Sofia, no banco
-- EM VIGOR, com dados criados na transação:
--   1) reserva com pacote de 4: débito (1 de 4), preço 0 e o evento 'pacote' com
--      o client_package_id, origem 'sofia';
--   2) a EQUIPE cancela (cancel_appointment como dona): a sessão volta (0 de 4),
--      com o evento 'pacote_estorno';
--   3) a CLIENTE cancela pelo WhatsApp (brizu_whatsapp_cancelar, o caminho do
--      link): a sessão volta;
--   4) a cliente REMARCA pelo WhatsApp e depois cancela: o mesmo atendimento
--      continua ligado ao pacote e a sessão volta uma vez só;
--   5) FALTA (brizu_mudar_status_atendimento 'no_show'): a sessão NÃO volta;
--   6) CONTRAPROVA POR MUTAÇÃO: sem o evento (o defeito antigo), o mesmo
--      cancelamento não devolve nada — a prova depende do evento;
--   7) REPARO (private.brizu_reparo_pacote_da_sofia): a reserva antiga sem evento
--      cujo pacote debitado tem prova (mesma transação e mesmo saldo do marcador) é
--      ligada; rodar de novo não liga outra vez;
--   8) a cancelada fica de fora, contada; a reparada devolve no cancelamento;
--   9) sem a prova não liga, mesmo com um pacote compatível só ou com o mesmo saldo.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_tz constant text := 'America/Sao_Paulo';
  v_tel constant text := '11955557777';
  v_whats constant text := '55' || v_tel;  -- o remetente do WhatsApp vem sempre com o 55
  v_loja uuid; v_prof uuid; v_serv uuid; v_cli uuid; v_pacote uuid; v_cp uuid;
  v_msg uuid[] := ARRAY[]::uuid[];
  v_dia timestamptz;
  e1 constant uuid := gen_random_uuid();
  r record;
  v_res text;
  v_j jsonb;
  v_a1 uuid; v_a2 uuid; v_a3 uuid; v_a4 uuid; v_a5 uuid; v_a6 uuid;
  v_ok boolean;
  i integer;
  v_passos integer := 0;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-sofia-pacote-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Sofia pacote', 'prova-sofia-pacote-' || replace(v_dona::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova Sofia pacote', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_loja, 'Prova Sofia pacote', 50, 30, true, true) RETURNING id INTO v_serv;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Pacote', v_tel)
    RETURNING id INTO v_cli;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  VALUES (v_loja, 'Prova pacote de 4', 4, ARRAY[v_serv]) RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at, created_at)
  VALUES (v_loja, v_cli, v_pacote, 4, 0, now() + interval '90 days', now() - interval '1 day')
  RETURNING id INTO v_cp;
  -- uma conversa por reserva (cada mensagem é a de entrada mais recente da sua)
  FOR i IN 1..6 LOOP
    WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
               VALUES (v_loja, '1195555' || lpad(i::text, 4, '0')) RETURNING id)
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
      SELECT c.id, v_loja, 'inbound', 'pode marcar ' || i FROM c
    RETURNING id INTO v_res;
    v_msg := v_msg || v_res::uuid;
  END LOOP;
  SET LOCAL session_replication_role = origin;

  v_dia := ((date_trunc('day', now() AT TIME ZONE v_tz) + interval '5 days 9 hours') AT TIME ZONE v_tz);

  -- a Sofia reserva como service_role
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1) reserva com pacote: débito, preço 0 e o evento
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[1], e1, v_loja, v_prof, v_serv, v_cli, v_dia, v_dia + interval '30 minutes', 50);
  v_a1 := r.reserva_id;
  IF NOT r.ok OR NOT r.pacote_consumido OR r.sessoes_restantes IS DISTINCT FROM 3
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 1
     OR (SELECT price FROM public.appointments WHERE id = v_a1) <> 0 THEN
    RAISE EXCEPTION '1) a reserva deveria debitar uma sessão (1 de 4) e zerar o preço: %', row_to_json(r);
  END IF;
  SELECT h.detalhes INTO v_j FROM public.appointment_status_history h
   WHERE h.appointment_id = v_a1 AND h.evento = 'pacote' AND h.origem = 'sofia' AND h.feito_por IS NULL;
  IF v_j IS NULL OR (v_j ->> 'client_package_id')::uuid IS DISTINCT FROM v_cp
     OR (v_j ->> 'sessions_used')::int <> 1 OR (v_j ->> 'total_sessions')::int <> 4 THEN
    RAISE EXCEPTION '1) a reserva deveria gravar o evento pacote com o pacote debitado: %', v_j;
  END IF;
  v_passos := v_passos + 1;

  -- 2) a equipe cancela: a sessão volta
  PERFORM set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  SELECT * INTO r FROM public.cancel_appointment(v_a1, 'prova');
  IF NOT r.ok OR (SELECT status::text FROM public.appointments WHERE id = v_a1) <> 'canceled'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0
     OR NOT EXISTS (SELECT 1 FROM public.appointment_status_history h
                     WHERE h.appointment_id = v_a1 AND h.evento = 'pacote_estorno'
                       AND (h.detalhes ->> 'devolvida')::boolean) THEN
    RAISE EXCEPTION '2) o cancelamento pela equipe deveria devolver a sessão (0 de 4): % / usadas %',
      row_to_json(r), (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  v_passos := v_passos + 1;

  -- 3) a cliente cancela pelo WhatsApp: a sessão volta
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[2], e1, v_loja, v_prof, v_serv, v_cli, v_dia + interval '1 hour', v_dia + interval '90 minutes', 50);
  v_a2 := r.reserva_id;
  IF NOT r.ok OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 1 THEN
    RAISE EXCEPTION '3) a 2ª reserva deveria debitar: %', row_to_json(r);
  END IF;
  v_res := public.brizu_whatsapp_cancelar(v_loja, v_whats, v_a2, 'não posso ir');
  IF v_res IS DISTINCT FROM 'cancelado'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0 THEN
    RAISE EXCEPTION '3) o cancelamento pela cliente deveria devolver a sessão: % / usadas %',
      v_res, (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  v_passos := v_passos + 1;

  -- 4) remarca e cancela: o mesmo atendimento, devolução uma vez só
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[3], e1, v_loja, v_prof, v_serv, v_cli, v_dia + interval '2 hours', v_dia + interval '150 minutes', 50);
  v_a3 := r.reserva_id;
  v_res := public.brizu_whatsapp_remarcar(v_loja, v_whats, v_a3, v_dia + interval '1 day');
  IF v_res IS DISTINCT FROM 'remarcado'
     OR (SELECT starts_at FROM public.appointments WHERE id = v_a3) <> v_dia + interval '1 day'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 1 THEN
    RAISE EXCEPTION '4) a remarcação deveria mover o atendimento sem mexer no pacote: % / usadas %',
      v_res, (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  v_res := public.brizu_whatsapp_cancelar(v_loja, v_whats, v_a3, NULL);
  IF v_res IS DISTINCT FROM 'cancelado'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0 THEN
    RAISE EXCEPTION '4) cancelar depois de remarcar deveria devolver a sessão: % / usadas %',
      v_res, (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  -- cancelar de novo não devolve outra
  v_res := public.brizu_whatsapp_cancelar(v_loja, v_whats, v_a3, NULL);
  IF (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0
     OR (SELECT count(*) FROM public.appointment_status_history
          WHERE appointment_id = v_a3 AND evento = 'pacote_estorno') <> 1 THEN
    RAISE EXCEPTION '4) a devolução deveria acontecer uma vez só (%)', v_res;
  END IF;
  v_passos := v_passos + 1;

  -- 5) falta: a sessão NÃO volta
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[4], e1, v_loja, v_prof, v_serv, v_cli, v_dia + interval '3 hours', v_dia + interval '210 minutes', 50);
  v_a4 := r.reserva_id;
  PERFORM set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  v_j := public.brizu_mudar_status_atendimento(v_a4, 'no_show');
  IF NOT coalesce((v_j ->> 'ok')::boolean, false)
     OR (SELECT status::text FROM public.appointments WHERE id = v_a4) <> 'no_show'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 1
     OR EXISTS (SELECT 1 FROM public.appointment_status_history
                 WHERE appointment_id = v_a4 AND evento = 'pacote_estorno') THEN
    RAISE EXCEPTION '5) a falta deveria manter a sessão consumida: % / usadas %',
      v_j, (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  v_passos := v_passos + 1;

  -- 6) contraprova por mutação: sem o evento (o defeito antigo), o cancelamento
  -- não devolve. Num sub-bloco desfeito no fim (o estado volta ao de antes).
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[5], e1, v_loja, v_prof, v_serv, v_cli, v_dia + interval '4 hours', v_dia + interval '270 minutes', 50);
  v_a5 := r.reserva_id;
  BEGIN
    DELETE FROM public.appointment_status_history WHERE appointment_id = v_a5 AND evento = 'pacote';
    v_res := public.brizu_whatsapp_cancelar(v_loja, v_whats, v_a5, NULL);
    v_ok := v_res = 'cancelado'
            AND (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) = 2;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'prova_mutacao:' || v_ok::text;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'prova_mutacao:true' THEN
      RAISE EXCEPTION '6) sem o evento o cancelamento não deveria devolver (a prova não discrimina): %', SQLERRM;
    END IF;
  END;
  IF (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 2
     OR (SELECT status::text FROM public.appointments WHERE id = v_a5) = 'canceled' THEN
    RAISE EXCEPTION '6) o sub-bloco da mutação deveria ser desfeito';
  END IF;
  v_passos := v_passos + 1;

  -- 7) reparo: a reserva v_a5 vira "antiga" (sem evento). A transação é uma só aqui, então o
  -- updated_at do pacote é o created_at do marcador, como na reserva de verdade
  DELETE FROM public.appointment_status_history WHERE appointment_id = v_a5 AND evento = 'pacote';
  v_j := private.brizu_reparo_pacote_da_sofia();
  IF (v_j ->> 'ligadas')::int <> 1
     OR (SELECT (h.detalhes ->> 'client_package_id')::uuid FROM public.appointment_status_history h
          WHERE h.appointment_id = v_a5 AND h.evento = 'pacote') IS DISTINCT FROM v_cp THEN
    RAISE EXCEPTION '7) o reparo deveria ligar a reserva ao pacote debitado: %', v_j;
  END IF;
  -- idempotente
  v_j := private.brizu_reparo_pacote_da_sofia();
  IF (v_j ->> 'ligadas')::int <> 0
     OR (SELECT count(*) FROM public.appointment_status_history
          WHERE appointment_id = v_a5 AND evento = 'pacote') <> 1 THEN
    RAISE EXCEPTION '7) rodar o reparo de novo não deveria ligar outra vez: %', v_j;
  END IF;
  v_passos := v_passos + 1;

  -- 8) a cancelada antiga fica de fora, contada (a sessão dela é decisão da dona)
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg[6], e1, v_loja, v_prof, v_serv, v_cli, v_dia + interval '5 hours', v_dia + interval '330 minutes', 50);
  v_a6 := r.reserva_id;
  DELETE FROM public.appointment_status_history WHERE appointment_id = v_a6 AND evento = 'pacote';
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_a6;
  SET LOCAL session_replication_role = origin;
  v_j := private.brizu_reparo_pacote_da_sofia();
  IF (v_j ->> 'ligadas')::int <> 0 OR (v_j ->> 'canceladas_sem_devolucao')::int < 1
     OR EXISTS (SELECT 1 FROM public.appointment_status_history
                 WHERE appointment_id = v_a6 AND evento = 'pacote') THEN
    RAISE EXCEPTION '8) o reparo não deveria ligar a reserva cancelada: %', v_j;
  END IF;
  -- a reserva reparada (v_a5) devolve no cancelamento: de 3 usadas para 2
  v_res := public.brizu_whatsapp_cancelar(v_loja, v_whats, v_a5, NULL);
  IF v_res IS DISTINCT FROM 'cancelado'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 2 THEN
    RAISE EXCEPTION '8) a reserva reparada deveria devolver no cancelamento: % / usadas %',
      v_res, (SELECT sessions_used FROM public.client_packages WHERE id = v_cp);
  END IF;
  v_passos := v_passos + 1;

  -- 9) sem a prova do pacote debitado não liga, nem quando há um pacote compatível só: o da
  -- reserva v_a4 já foi mexido (o saldo não é o que o marcador guardou, 3)
  DELETE FROM public.appointment_status_history WHERE appointment_id = v_a4 AND evento = 'pacote';
  v_j := private.brizu_reparo_pacote_da_sofia();
  IF (v_j ->> 'ligadas')::int <> 0 OR (v_j ->> 'sem_prova_do_pacote')::int < 1 THEN
    RAISE EXCEPTION '9) com o pacote já mexido o reparo não deveria ligar: %', v_j;
  END IF;
  -- e outro pacote do cliente com o MESMO saldo (3), mas gravado noutra hora: também não
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at, created_at, updated_at)
  VALUES (v_loja, v_cli, v_pacote, 4, 1, now() + interval '90 days', now() - interval '2 days',
          now() - interval '1 second');
  SET LOCAL session_replication_role = origin;
  v_j := private.brizu_reparo_pacote_da_sofia();
  IF (v_j ->> 'ligadas')::int <> 0
     OR EXISTS (SELECT 1 FROM public.appointment_status_history
                 WHERE appointment_id = v_a4 AND evento = 'pacote') THEN
    RAISE EXCEPTION '9) um pacote que não foi o debitado não deveria ser ligado: %', v_j;
  END IF;
  v_passos := v_passos + 1;

  -- só o dono da função (migração) executa o reparo
  IF has_function_privilege('authenticated', 'private.brizu_reparo_pacote_da_sofia()', 'EXECUTE')
     OR has_function_privilege('anon', 'private.brizu_reparo_pacote_da_sofia()', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_reparo_pacote_da_sofia()', 'EXECUTE') THEN
    RAISE EXCEPTION 'o reparo não deveria ser executável pelos papéis da API';
  END IF;
  v_passos := v_passos + 1;

  IF v_passos < 10 THEN
    RAISE EXCEPTION 'só % de 10 passos rodaram', v_passos;
  END IF;
  RAISE NOTICE 'ok: sofia pacote volta no cancelamento (% passos)', v_passos;
END
$$;

ROLLBACK;
