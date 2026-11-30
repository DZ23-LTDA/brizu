-- Verificação da ficha de cliente com conta no agendamento público
-- (migrações 20261124001610 e 001620). Roda tudo numa transação e desfaz no fim.
--
--   PGOPTIONS='-c brizu.verificacao_local=sim' psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f supabase/verificacoes/agendamento-cliente-com-conta.sql
--
-- SÓ em banco local ou de teste: sem brizu.verificacao_local=sim ela recusa,
-- porque mexe numa loja real (apaga e cria uma ficha, cria agendamentos) até o
-- ROLLBACK e segura a trava do profissional enquanto procura horário.
--
-- Termina com ERRO se alguma regra falhar. Cria uma ficha com conta (usa um
-- usuário existente de auth.users) numa loja com profissional e serviço ativos,
-- e tenta agendar no primeiro horário livre de daqui a 30 dias.
BEGIN;

DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int;
  v_dono uuid; v_outra uuid;
  v_ini timestamptz; v_fim timestamptz;
  v_tel text := '11900000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_r record; v_nome text; v_n int := 0; v_f text; v_conv uuid; v_outra_loja uuid;
BEGIN
  IF coalesce(current_setting('brizu.verificacao_local', true), '') <> 'sim' THEN
    RAISE EXCEPTION 'recusado: rode só em banco local/teste com brizu.verificacao_local=sim';
  END IF;

  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes
    INTO v_loja, v_prof, v_serv, v_dur
    FROM shops s
    JOIN services sv ON sv.shop_id = s.id AND sv.active
    JOIN professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id)
   LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'sem loja pronta para agendar'; END IF;

  SELECT id INTO v_dono FROM auth.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_outra FROM auth.users WHERE id <> v_dono ORDER BY created_at LIMIT 1;
  IF v_outra IS NULL THEN RAISE EXCEPTION 'precisa de dois usuários em auth.users'; END IF;

  -- ficha com conta (como link_clients_to_auth_user deixa) com telefone único
  DELETE FROM clients WHERE shop_id = v_loja AND auth_user_id = v_dono;
  INSERT INTO clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'Ficha Com Conta', v_tel, v_dono);

  -- primeiro horário em que a função aceita (sem conflito de agenda)
  FOR v_ini IN
    SELECT g FROM generate_series(
      date_trunc('day', now() + interval '30 days') + interval '9 hours',
      date_trunc('day', now() + interval '32 days') + interval '17 hours',
      interval '15 minutes') g
  LOOP
    v_fim := v_ini + make_interval(mins => v_dur);
    SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_fim, 'Outro Nome', v_tel, NULL, NULL,
      'verif-conta-1-' || md5(random()::text), v_dono);
    EXIT WHEN v_r.ok;
    v_n := v_n + 1;
    IF v_r.error NOT IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar') THEN
      RAISE EXCEPTION 'logada na conta da ficha: erro inesperado %', v_r.error;
    END IF;
  END LOOP;
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION 'nenhum horário livre encontrado'; END IF;
  SELECT c.name INTO v_nome FROM appointments a JOIN clients c ON c.id = a.client_id WHERE a.id = v_r.appointment_id;
  IF v_nome <> 'Ficha Com Conta' THEN RAISE EXCEPTION '1: nome da ficha mudou para %', v_nome; END IF;
  IF coalesce(current_setting('brizu.agendamento_conta', true), '') <> '' THEN
    RAISE EXCEPTION '1: a marca da conta ficou ligada depois da chamada';
  END IF;
  -- libera o horário para os próximos casos
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Intruso', v_tel, NULL, NULL, 'verif-conta-2-' || md5(random()::text), NULL);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '2 (sem login): %', v_r.error; END IF;

  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Intruso', v_tel, NULL, NULL, 'verif-conta-3-' || md5(random()::text), v_outra);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '3 (outra conta): %', v_r.error; END IF;

  SELECT * INTO v_r FROM public.book_appointment_guest(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Fulano', v_tel);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '4 (interna sem marca): %', v_r.error; END IF;

  -- WhatsApp sem conversa conhecida: o telefone não tem prova; recusa
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, 'verif-conv-' || md5(random()::text));
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '5a (WhatsApp sem conversa): %', v_r.error; END IF;

  -- WhatsApp com conversa desta loja de OUTRO telefone (com mensagem real): recusa
  DELETE FROM whatsapp_conversations WHERE phone IN ('55' || v_tel, '5511977776666');
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_loja, '5511977776666') RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'verif-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '5b (conversa de outro telefone): %', v_r.error; END IF;

  -- conversa do MESMO telefone (com 55, como o webhook grava) e mensagem real,
  -- mas de OUTRA loja: recusa
  SELECT id INTO v_outra_loja FROM shops WHERE id <> v_loja LIMIT 1;
  IF v_outra_loja IS NULL THEN RAISE EXCEPTION 'precisa de duas lojas'; END IF;
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_outra_loja, '55' || v_tel) RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_outra_loja, 'inbound', 'verif-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '5c (conversa de outra loja): %', v_r.error; END IF;

  -- conversa desta loja e do mesmo telefone, mas SEM mensagem do provedor (como
  -- as telas internas gravam, sem external_id): recusa
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_loja, '55' || v_tel) RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction) VALUES (v_conv, v_loja, 'inbound');
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  IF v_r.error IS DISTINCT FROM 'phone_linked_to_account' THEN RAISE EXCEPTION '5e (sem mensagem do provedor): %', v_r.error; END IF;

  -- com mensagem do provedor e o pedido formatado (+55 (11) …), a ficha local
  -- (sem 55) é achada pela mesma forma canônica: usa a ficha com conta
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'verif-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap',
    '+55 (' || substr(v_tel, 1, 2) || ') ' || substr(v_tel, 3, 5) || '-' || substr(v_tel, 8), v_conv::text);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '5d (conversa do remetente): %', v_r.error; END IF;
  SELECT c.name INTO v_nome FROM appointments a JOIN clients c ON c.id = a.client_id WHERE a.id = v_r.appointment_id;
  IF v_nome <> 'Ficha Com Conta' THEN RAISE EXCEPTION '5d: usou outra ficha (%)', v_nome; END IF;
  IF coalesce(current_setting('brizu.telefone_da_conversa', true), '') <> '' THEN
    RAISE EXCEPTION '5d: a marca da conversa ficou ligada depois da chamada';
  END IF;

  FOREACH v_f IN ARRAY ARRAY[
    'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text)',
    'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid)',
    'public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid)'
  ] LOOP
    IF has_function_privilege('anon', v_f, 'execute') OR has_function_privilege('authenticated', v_f, 'execute') THEN
      RAISE EXCEPTION '6: % executável por anon/authenticated', v_f;
    END IF;
    IF NOT has_function_privilege('service_role', v_f, 'execute') THEN
      RAISE EXCEPTION '6: service_role sem EXECUTE em %', v_f;
    END IF;
  END LOOP;

  RAISE NOTICE 'ok: ficha com conta — logada ok; sem login, outra conta, interna e WhatsApp sem prova recusam; WhatsApp do remetente ok; marcas limpas; permissões só service_role (% horários pulados)', v_n;
END $$;

ROLLBACK;
