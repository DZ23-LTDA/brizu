-- Comportamento de sofia_reservar_por_mensagem (migração 20261124001770) no
-- banco EM VIGOR, com dados criados na transação:
--   - mensagem inválida (de saída, de outra loja, sem execução): recusada, nada
--     gravado;
--   - execução 1: reserva nova grava a reserva e o marcador (ordinal 1); um
--     SEGUNDO pedido igual na mesma execução ("eu e meu filho", outro
--     profissional) também reserva (ordinal 2);
--   - retry (execução 2): cada pedido igual devolve a SUA reserva já feita, sem
--     reservar; um terceiro pedido igual na mesma execução é repetição (devolve
--     a reserva já devolvida) e um pedido de outro horário não reserva
--     ('pedido_diferente');
--   - REPETIÇÃO na mesma execução (laço do agente): o mesmo pedido, sem outra
--     pessoa, devolve a reserva feita; com outra pessoa, reserva (e repetir
--     para a mesma pessoa devolve a dela);
--   - LIMITE: a mensagem não passa de 4 reservas (a 5ª é 'pedido_diferente',
--     erro limite_da_mensagem);
--   - reserva cancelada ou apagada depois: o retry da mesma mensagem NÃO a
--     recria ('ja_processada', com o status);
--   - MENSAGEM SUPERADA: com outra mensagem de entrada depois, a antiga não
--     reserva (a de saída não supera); o retry de reserva já feita, sim;
--   - mensagem NOVA com o mesmo pedido: reserva normalmente;
--   - PACOTE: a reserva nova debita UMA sessão do pacote que cobre o serviço e
--     zera o preço, na mesma transação (pacote de outro serviço, de outra loja,
--     vencido ou esgotado não é escolhido); o retry devolve o resultado do pacote
--     sem debitar de novo; se o marcador falha, nem a reserva nem o débito ficam;
--   - ATOMICIDADE: se o marcador falha, a reserva também não fica;
--   - só o service_role executa; anon/authenticated não leem o marcador.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- Gatilho de teste: o marcador falha quando a mensagem é a da prova de atomicidade
CREATE FUNCTION public.prova_sofia_falhar_marcador() RETURNS trigger
LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.message_id = (current_setting('prova.sofia_msg_falha', true))::uuid THEN
    RAISE EXCEPTION 'prova: falha ao gravar o marcador da Sofia' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$f$;
CREATE TRIGGER prova_sofia_falhar_marcador
  BEFORE INSERT ON public.sofia_reserva_da_mensagem
  FOR EACH ROW EXECUTE FUNCTION public.prova_sofia_falhar_marcador();

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_tz constant text := 'America/Sao_Paulo';
  v_loja uuid; v_loja2 uuid;
  v_prof uuid; v_prof2 uuid; v_serv uuid; v_cli uuid; v_conv uuid; v_conv2 uuid;
  v_msg uuid; v_msg_saida uuid; v_msg_outra_loja uuid; v_msg_nova uuid; v_msg_falha uuid;
  v_msg_prof uuid;
  v_msg_pacote uuid;
  v_msg_repete uuid; v_msg_limite uuid;
  v_conv_s uuid; v_msg_velha uuid; v_msg_superada uuid; v_msg_resposta uuid;
  v_pacote_loja2 uuid; v_cp_loja2 uuid; v_cp_vencido uuid; v_cp_esgotado uuid;
  i integer;
  v_pacote uuid;
  v_cpacote uuid;
  v_serv_outro uuid;
  v_pacote_outro uuid;
  v_cpacote_outro uuid;
  v_ini timestamptz; v_fim timestamptz;
  e1 constant uuid := gen_random_uuid();
  e2 constant uuid := gen_random_uuid();
  e3 constant uuid := gen_random_uuid();
  e4 constant uuid := gen_random_uuid();
  r record; r2 record; r3 record;
  v_reservas integer;
  v_falhou boolean;
  v_fn constant text := 'public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, '
    || 'timestamp with time zone, timestamp with time zone, numeric, text, text, boolean)';
  v_papel text;
BEGIN
  -- Dados PRÓPRIOS: loja pronta, dois profissionais, um serviço de 30 min,
  -- cliente, conversa e mensagens (gatilhos de cadastro desligados só aqui)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-sofia-msg-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-sofia-msg-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Sofia msg', 'prova-sofia-msg-' || replace(v_dona::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova Sofia msg B', 'prova-sofia-msg-' || replace(v_dona2::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja2;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova Sofia msg', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova Sofia msg', true)
    RETURNING id INTO v_prof2;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_loja, 'Prova Sofia msg', 50, 30, true, true) RETURNING id INTO v_serv;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv), (v_loja, v_prof2, v_serv);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  -- com conta, a cliente não passa pelo teto por número (20261124003436), provado em freios-da-reserva.sql
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente Prova', '11955554444', v_dona2)
    RETURNING id INTO v_cli;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '11955554444')
    RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja2, '11955554444')
    RETURNING id INTO v_conv2;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conv, v_loja, 'inbound', 'sim, pode marcar') RETURNING id INTO v_msg;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conv, v_loja, 'outbound', 'confirmo?') RETURNING id INTO v_msg_saida;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conv2, v_loja2, 'inbound', 'outra loja') RETURNING id INTO v_msg_outra_loja;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550001') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'quero marcar de novo' FROM c RETURNING id INTO v_msg_nova;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550002') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'falha' FROM c RETURNING id INTO v_msg_falha;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550003') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'com o primeiro' FROM c RETURNING id INTO v_msg_prof;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550004') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'com o pacote' FROM c RETURNING id INTO v_msg_pacote;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550005') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'eu e meu filho' FROM c RETURNING id INTO v_msg_repete;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955550006') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'marca tudo' FROM c RETURNING id INTO v_msg_limite;
  SET LOCAL session_replication_role = origin;

  -- a Sofia chama como service_role (a reserva do admin confere o papel)
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  v_ini := ((date_trunc('day', now() AT TIME ZONE v_tz) + interval '2 days 10 hours') AT TIME ZONE v_tz);
  v_fim := v_ini + interval '30 minutes';

  -- mensagem inválida: de saída, de outra loja, sem execução
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg_saida, e1, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50);
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_outra_loja, e1, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50);
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, NULL, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50);
  IF r.ok OR r.erro IS DISTINCT FROM 'mensagem_invalida'
     OR r2.ok OR r2.erro IS DISTINCT FROM 'mensagem_invalida'
     OR r3.ok OR r3.erro IS DISTINCT FROM 'mensagem_obrigatoria'
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem WHERE shop_id IN (v_loja, v_loja2)) THEN
    RAISE EXCEPTION 'mensagem inválida deveria ser recusada sem gravar: % / % / %',
      row_to_json(r), row_to_json(r2), row_to_json(r3);
  END IF;

  -- execução 1: dois pedidos iguais ("eu e meu filho"), dois profissionais
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg, e1, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50, 'Sofia');
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg, e1, v_loja, v_prof2, v_serv, v_cli, v_ini, v_fim, 50, 'Sofia');
  IF NOT r.ok OR r.situacao IS DISTINCT FROM 'nova' OR r.reserva_id IS NULL
     OR NOT r2.ok OR r2.situacao IS DISTINCT FROM 'nova' OR r2.reserva_id = r.reserva_id
     OR (SELECT array_agg(ordinal ORDER BY ordinal) FROM public.sofia_reserva_da_mensagem
          WHERE message_id = v_msg) IS DISTINCT FROM ARRAY[1, 2]
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'execução 1 deveria criar duas reservas com marcadores 1 e 2: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- retry (execução 2): cada pedido devolve a SUA reserva; um 3º igual e um de
  -- outro horário não reservam
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e2, v_loja, NULL, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id
     OR r3.status_reserva IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION 'retry: o 1º pedido deveria devolver a 1ª reserva: %', row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e2, v_loja, v_prof2, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r2.reserva_id THEN
    RAISE EXCEPTION 'retry: o 2º pedido deveria devolver a 2ª reserva: %', row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e2, v_loja, NULL, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id
     OR r3.erro IS DISTINCT FROM 'repeticao'
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'retry: um 3º pedido igual na mesma execução é repetição, sem reservar: %',
      row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e3, v_loja, v_prof, v_serv, v_cli, v_ini + interval '1 hour', v_fim + interval '1 hour', 50);
  IF r3.ok OR r3.situacao IS DISTINCT FROM 'pedido_diferente' OR r3.erro IS DISTINCT FROM 'mensagem_ja_atendida'
     OR jsonb_array_length(r3.atendidos) <> 2
     OR (r3.atendidos -> 0 ->> 'appointment_id')::uuid IS DISTINCT FROM r.reserva_id
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'retry com outro horário não deveria reservar: %', row_to_json(r3);
  END IF;

  -- reserva cancelada e outra apagada depois: o retry NÃO recria
  UPDATE public.appointments SET status = 'canceled' WHERE id = r.reserva_id;
  DELETE FROM public.appointments WHERE id = r2.reserva_id;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e4, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id
     OR r3.status_reserva IS DISTINCT FROM 'canceled' THEN
    RAISE EXCEPTION 'retry da reserva cancelada deveria devolvê-la como cancelada: %', row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, e4, v_loja, v_prof2, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.status_reserva IS DISTINCT FROM 'apagada'
     OR (SELECT count(*) FROM public.appointments
          WHERE shop_id = v_loja AND status NOT IN ('canceled', 'no_show')) <> 0 THEN
    RAISE EXCEPTION 'retry da reserva apagada não deveria recriar: %', row_to_json(r3);
  END IF;

  -- SÓ CONSULTA (horário visto ocupado): a reserva desta mensagem volta; sem
  -- marcador, 'sem_marcador' e nada é reservado
  v_reservas := (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja);
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg, gen_random_uuid(), v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50, NULL, NULL, true);
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_nova, gen_random_uuid(), v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50, NULL, NULL, true);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id
     OR r2.ok OR r2.situacao IS DISTINCT FROM 'sem_marcador' OR r2.reserva_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem WHERE message_id = v_msg_nova)
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> v_reservas THEN
    RAISE EXCEPTION 'a consulta deveria devolver a reserva da mensagem ou sem_marcador, sem reservar: % / %',
      row_to_json(r3), row_to_json(r2);
  END IF;

  -- a serialização com a chegada de mensagens depende de TODA mensagem gravada
  -- atualizar a linha da conversa (gatilho trg_wa_msg_bump): tem de existir e
  -- estar ligado
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgrelid = 'public.whatsapp_messages'::regclass
       AND t.tgname = 'trg_wa_msg_bump' AND t.tgenabled IN ('O', 'A')
       AND p.proname = 'bump_wa_conversation'
       AND p.prosrc ~* 'update\s+public\.whatsapp_conversations'
  ) THEN
    RAISE EXCEPTION 'o gatilho trg_wa_msg_bump (que serializa mensagem x reserva) sumiu ou está desligado';
  END IF;

  -- MENSAGEM SUPERADA: o cliente mandou outra depois (enquanto o modelo
  -- pensava) — a antiga não reserva; a nova reserva; e o retry de reserva já
  -- feita pela antiga continua devolvendo a reserva
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '11955559999')
    RETURNING id INTO v_conv_s;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
    VALUES (v_conv_s, v_loja, 'inbound', 'marca 13h', now() - interval '2 minutes')
    RETURNING id INTO v_msg_velha;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
    VALUES (v_conv_s, v_loja, 'inbound', 'marca 14h', now() - interval '1 minute')
    RETURNING id INTO v_msg_superada;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
    VALUES (v_conv_s, v_loja, 'outbound', 'ok', now()) RETURNING id INTO v_msg_resposta;
  SET LOCAL session_replication_role = origin;
  -- a mais velha, com outra mensagem de entrada depois, não reserva
  v_reservas := (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja);
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_velha, e1, v_loja, v_prof, v_serv, v_cli, v_ini + interval '11 hours',
    v_fim + interval '11 hours', 50);
  IF r3.ok OR r3.erro IS DISTINCT FROM 'mensagem_superada'
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> v_reservas
     OR EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem WHERE message_id = v_msg_velha) THEN
    RAISE EXCEPTION 'mensagem superada (há outra de entrada depois) não deveria reservar: %', row_to_json(r3);
  END IF;
  -- a mais recente de entrada reserva (a de saída depois dela não supera)
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_superada, e1, v_loja, v_prof, v_serv, v_cli, v_ini + interval '12 hours',
    v_fim + interval '12 hours', 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'nova' THEN
    RAISE EXCEPTION 'a mensagem de entrada mais recente deveria reservar: %', row_to_json(r3);
  END IF;
  -- chega outra mensagem de entrada: o retry da que reservou devolve a reserva
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
    VALUES (v_conv_s, v_loja, 'inbound', 'obrigado', now() + interval '1 minute');
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_superada, e2, v_loja, v_prof, v_serv, v_cli, v_ini + interval '12 hours',
    v_fim + interval '12 hours', 50);
  IF NOT r2.ok OR r2.situacao IS DISTINCT FROM 'ja_processada' OR r2.reserva_id IS DISTINCT FROM r3.reserva_id THEN
    RAISE EXCEPTION 'o retry de reserva já feita deveria devolvê-la mesmo com mensagem nova: %', row_to_json(r2);
  END IF;

  -- mensagem NOVA com o mesmo pedido: reserva normalmente
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_nova, e4, v_loja, v_prof, v_serv, v_cli, v_ini, v_fim, 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'nova' OR r3.reserva_id = r.reserva_id THEN
    RAISE EXCEPTION 'mensagem nova deveria reservar: %', row_to_json(r3);
  END IF;

  -- retry que pede OUTRO profissional no mesmo horário: não é o pedido atendido
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg_prof, e1, v_loja, v_prof, v_serv, v_cli, v_ini + interval '3 hours',
    v_fim + interval '3 hours', 50);
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_prof, e2, v_loja, v_prof2, v_serv, v_cli, v_ini + interval '3 hours',
    v_fim + interval '3 hours', 50);
  IF NOT r.ok OR r.situacao IS DISTINCT FROM 'nova'
     OR r2.ok OR r2.situacao IS DISTINCT FROM 'pedido_diferente' THEN
    RAISE EXCEPTION 'retry com outro profissional deveria ser pedido_diferente: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- REPETIÇÃO na mesma execução: o laço do agente repete a ferramenta
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e1, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50);
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e1, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50);
  IF NOT r.ok OR r.situacao IS DISTINCT FROM 'nova'
     OR NOT r2.ok OR r2.situacao IS DISTINCT FROM 'ja_processada' OR r2.reserva_id IS DISTINCT FROM r.reserva_id
     OR r2.erro IS DISTINCT FROM 'repeticao'
     OR (SELECT count(*) FROM public.sofia_reserva_da_mensagem WHERE message_id = v_msg_repete) <> 1 THEN
    RAISE EXCEPTION 'repetir o pedido na mesma execução não deveria reservar de novo: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;
  -- outra pessoa ("eu e meu filho") reserva; repetir para ela devolve a dela
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e1, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50, NULL, '  Filho ');
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e1, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50, NULL, 'FILHO');
  IF NOT r2.ok OR r2.situacao IS DISTINCT FROM 'nova' OR r2.reserva_id = r.reserva_id
     OR NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r2.reserva_id
     OR (SELECT array_agg(pessoa ORDER BY ordinal) FROM public.sofia_reserva_da_mensagem
          WHERE message_id = v_msg_repete) IS DISTINCT FROM ARRAY[NULL, 'filho'] THEN
    RAISE EXCEPTION 'outra pessoa deveria reservar uma vez só: % / %', row_to_json(r2), row_to_json(r3);
  END IF;
  -- retry dessa mensagem: o 1º pedido devolve a do cliente e o da outra pessoa,
  -- a dela (cada marcador serve uma vez por execução)
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e2, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id THEN
    RAISE EXCEPTION 'retry: o pedido do cliente deveria devolver a reserva dele: %', row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e2, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50, NULL, 'Filho');
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r2.reserva_id THEN
    RAISE EXCEPTION 'retry: o pedido da outra pessoa deveria devolver a reserva dela: %', row_to_json(r3);
  END IF;
  -- outro retry, na ORDEM INVERSA: cada pessoa recebe a sua
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e3, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50, NULL, 'Filho');
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r2.reserva_id THEN
    RAISE EXCEPTION 'retry inverso: a outra pessoa deveria receber a reserva dela: %', row_to_json(r3);
  ELSIF r3.erro IS NOT NULL THEN
    RAISE EXCEPTION 'retry de outra execução não é repetição: %', row_to_json(r3);
  END IF;
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_repete, e3, v_loja, NULL, v_serv, v_cli, v_ini + interval '5 hours',
    v_fim + interval '5 hours', 50);
  IF NOT r3.ok OR r3.situacao IS DISTINCT FROM 'ja_processada' OR r3.reserva_id IS DISTINCT FROM r.reserva_id THEN
    RAISE EXCEPTION 'retry inverso: o cliente deveria receber a reserva dele: %', row_to_json(r3);
  END IF;

  -- LIMITE: no máximo 4 reservas por mensagem
  FOR i IN 1..4 LOOP
    SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
      v_msg_limite, e1, v_loja, NULL, v_serv, v_cli, v_ini + make_interval(hours => 5 + i),
      v_fim + make_interval(hours => 5 + i), 50);
    IF NOT r.ok OR r.situacao IS DISTINCT FROM 'nova' THEN
      RAISE EXCEPTION 'a reserva % da mensagem deveria passar: %', i, row_to_json(r);
    END IF;
  END LOOP;
  v_reservas := (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja);
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg_limite, e1, v_loja, NULL, v_serv, v_cli, v_ini + interval '10 hours',
    v_fim + interval '10 hours', 50);
  IF r.ok OR r.situacao IS DISTINCT FROM 'pedido_diferente' OR r.erro IS DISTINCT FROM 'limite_da_mensagem'
     OR jsonb_array_length(r.atendidos) <> 4
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> v_reservas THEN
    RAISE EXCEPTION 'a 5ª reserva da mensagem deveria ser recusada: %', row_to_json(r);
  END IF;

  -- PACOTE: o cliente tem um pacote de 3 sessões que cobre o serviço
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  VALUES (v_loja, 'Prova Sofia msg', 3, ARRAY[v_serv]) RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used)
  VALUES (v_loja, v_cli, v_pacote, 3, 0) RETURNING id INTO v_cpacote;
  -- armadilha: pacote do mesmo cliente para OUTRO serviço, que vence antes (seria
  -- o escolhido se o filtro de serviço faltasse)
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_loja, 'Prova Sofia msg outro', 70, 30, true, true) RETURNING id INTO v_serv_outro;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  VALUES (v_loja, 'Prova Sofia msg outro', 3, ARRAY[v_serv_outro]) RETURNING id INTO v_pacote_outro;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at)
  VALUES (v_loja, v_cli, v_pacote_outro, 3, 0, now() + interval '1 day')
  RETURNING id INTO v_cpacote_outro;
  -- armadilhas que vencem antes e cobrem o serviço: pacote de OUTRA loja,
  -- pacote vencido e pacote esgotado (nenhum pode ser escolhido)
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  VALUES (v_loja2, 'Prova Sofia msg B', 3, ARRAY[v_serv]) RETURNING id INTO v_pacote_loja2;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at)
  VALUES (v_loja, v_cli, v_pacote_loja2, 3, 0, now() + interval '1 hour')
  RETURNING id INTO v_cp_loja2;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at)
  VALUES (v_loja, v_cli, v_pacote, 3, 0, now() - interval '1 day')
  RETURNING id INTO v_cp_vencido;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used,
                                      expires_at)
  VALUES (v_loja, v_cli, v_pacote, 3, 3, now() + interval '2 hours')
  RETURNING id INTO v_cp_esgotado;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(
    v_msg_pacote, e1, v_loja, v_prof, v_serv, v_cli, v_ini + interval '4 hours',
    v_fim + interval '4 hours', 50, 'Agendado via Sofia · para: filho');
  IF NOT r.ok OR r.situacao IS DISTINCT FROM 'nova' OR NOT r.pacote_consumido
     OR r.sessoes_restantes IS DISTINCT FROM 2
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cpacote) <> 1
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cpacote_outro) <> 0
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp_loja2) <> 0
     OR (SELECT sessions_used::text || status FROM public.client_packages WHERE id = v_cp_vencido) <> '0active'
     OR (SELECT sessions_used::text || status FROM public.client_packages WHERE id = v_cp_esgotado) <> '3active'
     OR (SELECT price FROM public.appointments WHERE id = r.reserva_id) <> 0
     -- a nota da reserva (ex.: para quem é) continua, com o pacote acrescentado
     OR (SELECT notes FROM public.appointments WHERE id = r.reserva_id)
          IS DISTINCT FROM 'Agendado via Sofia · para: filho · Pago via pacote (sessão consumida pela Sofia)' THEN
    RAISE EXCEPTION 'a reserva deveria debitar uma sessão do pacote e zerar o preço: %', row_to_json(r);
  END IF;
  -- retry: o resultado do pacote volta do marcador, sem debitar de novo
  SELECT * INTO r2 FROM public.sofia_reservar_por_mensagem(
    v_msg_pacote, e2, v_loja, v_prof, v_serv, v_cli, v_ini + interval '4 hours',
    v_fim + interval '4 hours', 50);
  IF NOT r2.ok OR r2.situacao IS DISTINCT FROM 'ja_processada' OR r2.reserva_id IS DISTINCT FROM r.reserva_id
     OR NOT r2.pacote_consumido OR r2.sessoes_restantes IS DISTINCT FROM 2
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cpacote) <> 1 THEN
    RAISE EXCEPTION 'o retry não deveria debitar o pacote de novo: %', row_to_json(r2);
  END IF;
  -- retry em que só o cliente tinha sido atendido: o pedido da OUTRA pessoa,
  -- chamado PRIMEIRO, não recebe a reserva do cliente
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_pacote, e3, v_loja, v_prof, v_serv, v_cli, v_ini + interval '4 hours',
    v_fim + interval '4 hours', 50, NULL, 'Filho');
  IF r3.ok OR r3.situacao IS DISTINCT FROM 'pedido_diferente' OR r3.reserva_id IS NOT NULL THEN
    RAISE EXCEPTION 'a outra pessoa nunca atendida não pode receber a reserva do cliente: %', row_to_json(r3);
  END IF;
  -- no mesmo retry, um pedido igual para OUTRA pessoa (que nunca foi atendida):
  -- o marcador do cliente já serviu nesta execução, então pergunta antes
  SELECT * INTO r3 FROM public.sofia_reservar_por_mensagem(
    v_msg_pacote, e2, v_loja, v_prof, v_serv, v_cli, v_ini + interval '4 hours',
    v_fim + interval '4 hours', 50, NULL, 'Filho');
  IF r3.ok OR r3.situacao IS DISTINCT FROM 'pedido_diferente'
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cpacote) <> 1 THEN
    RAISE EXCEPTION 'outra pessoa nunca atendida não deveria reusar o marcador já servido: %', row_to_json(r3);
  END IF;

  -- ATOMICIDADE: o marcador falha -> a reserva também não fica
  PERFORM set_config('prova.sofia_msg_falha', v_msg_falha::text, true);
  v_reservas := (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja);
  v_falhou := false;
  BEGIN
    PERFORM * FROM public.sofia_reservar_por_mensagem(
      v_msg_falha, e1, v_loja, v_prof2, v_serv, v_cli, v_ini + interval '2 hours',
      v_fim + interval '2 hours', 50);
  EXCEPTION WHEN raise_exception THEN
    v_falhou := SQLERRM = 'prova: falha ao gravar o marcador da Sofia';
  END;
  IF NOT v_falhou
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> v_reservas
     OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cpacote) <> 1 THEN
    RAISE EXCEPTION 'o marcador falhou mas a reserva (ou o débito do pacote) ficou, ou a falha não subiu';
  END IF;

  -- só o servidor executa; o marcador não é legível por anon/authenticated
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel, v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% não pode executar %', v_papel, v_fn;
    END IF;
    IF has_table_privilege(v_papel, 'public.sofia_reserva_da_mensagem', 'SELECT') THEN
      RAISE EXCEPTION '% não pode ler o marcador da Sofia', v_papel;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role deveria executar %', v_fn;
  END IF;

  RAISE NOTICE 'reserva da Sofia por mensagem (comportamento) OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-sofia-msg-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-sofia-msg-%')
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'prova_sofia_falhar_marcador') THEN
    RAISE EXCEPTION 'a prova da reserva da Sofia por mensagem deixou dados para trás';
  END IF;
END $$;
