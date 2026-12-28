-- Verificação da ficha de cliente com conta no agendamento público
-- (migrações 20261124001610 e 001620; casos 7 a 10: 20261124002250). Roda tudo numa transação e desfaz no fim.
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

-- 20261124003411: quem não provou ser a pessoa não é recusado (a recusa dizia que o número é de cliente). A reserva cai numa
-- ficha a conferir, sem conta, e a ficha com conta não é tocada
CREATE FUNCTION pg_temp.a_conferir(_caso text, _ok boolean, _horario uuid, _erro text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION '%: recusou: %', _caso, _erro; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.appointments a JOIN public.clients c ON c.id = a.client_id
                  WHERE a.id = _horario AND c.telefone_em_conciliacao AND c.auth_user_id IS NULL AND c.name <> 'Ficha Com Conta') THEN
    RAISE EXCEPTION '%: a reserva não ficou numa ficha a conferir', _caso;
  END IF;
  DELETE FROM public.appointments WHERE id = _horario;
END $f$;

DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int;
  v_dono uuid; v_outra uuid;
  v_ini timestamptz; v_fim timestamptz;
  v_tel text := '11900000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel2 text := '11910000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel3 text := '11920000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel4 text := '11930000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel5 text := '11940000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel6 text := '11950000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel7 text := '11960000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel8 text := '11970000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_tel9 text := '11980000' || lpad((floor(random() * 1000))::int::text, 3, '0');
  v_nova uuid; v_atac uuid; v_appt uuid; v_vistos int;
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
  -- 20261124002330: a conta logada fica em agendado_por
  IF (SELECT agendado_por FROM appointments WHERE id = v_r.appointment_id) IS DISTINCT FROM v_dono THEN
    RAISE EXCEPTION '1: agendado_por não é a conta logada';
  END IF;
  IF coalesce(current_setting('brizu.agendamento_conta', true), '') <> '' THEN
    RAISE EXCEPTION '1: a marca da conta ficou ligada depois da chamada';
  END IF;
  -- libera o horário para os próximos casos
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Intruso', v_tel, NULL, NULL, 'verif-conta-2-' || md5(random()::text), NULL);
  PERFORM pg_temp.a_conferir('2 (sem login)', v_r.ok, v_r.appointment_id, v_r.error);

  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Intruso', v_tel, NULL, NULL, 'verif-conta-3-' || md5(random()::text), v_outra);
  PERFORM pg_temp.a_conferir('3 (outra conta)', v_r.ok, v_r.appointment_id, v_r.error);

  SELECT * INTO v_r FROM public.book_appointment_guest(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Fulano', v_tel);
  PERFORM pg_temp.a_conferir('4 (interna sem marca)', v_r.ok, v_r.appointment_id, v_r.error);

  -- WhatsApp sem conversa conhecida: o telefone não tem prova; recusa
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, 'verif-conv-' || md5(random()::text));
  PERFORM pg_temp.a_conferir('5a (WhatsApp sem conversa)', v_r.ok, v_r.appointment_id, v_r.error);

  -- WhatsApp com conversa desta loja de OUTRO telefone (com mensagem real): recusa
  DELETE FROM whatsapp_conversations WHERE phone IN ('55' || v_tel, '5511977776666');
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_loja, '5511977776666') RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'verif-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  PERFORM pg_temp.a_conferir('5b (conversa de outro telefone)', v_r.ok, v_r.appointment_id, v_r.error);

  -- conversa do MESMO telefone (com 55, como o webhook grava) e mensagem real,
  -- mas de OUTRA loja: recusa
  SELECT id INTO v_outra_loja FROM shops WHERE id <> v_loja LIMIT 1;
  IF v_outra_loja IS NULL THEN RAISE EXCEPTION 'precisa de duas lojas'; END IF;
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_outra_loja, '55' || v_tel) RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction, external_id)
  VALUES (v_conv, v_outra_loja, 'inbound', 'verif-' || md5(random()::text));
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  PERFORM pg_temp.a_conferir('5c (conversa de outra loja)', v_r.ok, v_r.appointment_id, v_r.error);

  -- conversa desta loja e do mesmo telefone, mas SEM mensagem do provedor (como
  -- as telas internas gravam, sem external_id): recusa
  INSERT INTO whatsapp_conversations (shop_id, phone) VALUES (v_loja, '55' || v_tel) RETURNING id INTO v_conv;
  INSERT INTO whatsapp_messages (conversation_id, shop_id, direction) VALUES (v_conv, v_loja, 'inbound');
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Zap', v_tel, v_conv::text);
  PERFORM pg_temp.a_conferir('5e (sem mensagem do provedor)', v_r.ok, v_r.appointment_id, v_r.error);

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
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 7 (20261124002250, F23 D1): ficha que já existe não recebe nada de quem
  -- agenda. Ficha sem conta e sem e-mail; alguém agenda com o telefone dela, outro
  -- nome e o próprio e-mail: o agendamento vai para ela, e nome e e-mail ficam.
  INSERT INTO clients (shop_id, name, phone)
  VALUES (v_loja, 'Ficha Sem Conta', v_tel2);
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Quem Agendou', v_tel2, 'quem-agendou@teste.invalid', NULL,
    'verif-conta-7-' || md5(random()::text), NULL);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '7 (ficha sem conta): %', v_r.error; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM appointments a JOIN clients c ON c.id = a.client_id
     WHERE a.id = v_r.appointment_id AND c.phone = v_tel2
       AND c.name = 'Ficha Sem Conta' AND c.email IS NULL
  ) THEN
    RAISE EXCEPTION '7: a ficha que já existia recebeu nome ou e-mail de quem agendou';
  END IF;
  IF (SELECT agendado_por FROM appointments WHERE id = v_r.appointment_id) IS NOT NULL THEN
    RAISE EXCEPTION '7: agendamento sem login ganhou agendado_por';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 7b (20261124002330): LOGADO, com o telefone de uma ficha que já existe sem
  -- conta: o agendamento vai para a ficha (que continua sem conta e sem nada de
  -- quem agendou) e a conta fica em agendado_por, para vê-lo no /app
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Quem Agendou', v_tel2, 'quem-agendou@teste.invalid', NULL,
    'verif-conta-7b-' || md5(random()::text), v_outra);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '7b (logado, ficha sem conta): %', v_r.error; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM appointments a JOIN clients c ON c.id = a.client_id
     WHERE a.id = v_r.appointment_id AND c.phone = v_tel2 AND c.auth_user_id IS NULL
       AND c.name = 'Ficha Sem Conta' AND c.email IS NULL
       AND a.agendado_por = v_outra
  ) THEN
    RAISE EXCEPTION '7b: agendado_por não é a conta logada (ou a ficha antiga mudou)';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 7c: id de conta que não existe (ou apagada) não vira agendado_por
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Quem Agendou', v_tel2, NULL, NULL,
    'verif-conta-7c-' || md5(random()::text), gen_random_uuid());
  IF coalesce(v_r.ok, false)
     AND (SELECT agendado_por FROM appointments WHERE id = v_r.appointment_id) IS NOT NULL THEN
    RAISE EXCEPTION '7c: conta inexistente virou agendado_por';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 8a (20261124002250, achado ALTO r4-2): logado numa conta SEM telefone
  -- provado, com o telefone de OUTRA pessoa que ainda não tem ficha na loja: a
  -- ficha nasce SEM conta, e a dona do telefone agenda normalmente depois
  -- (sem phone_linked_to_account). Contas novas só nesta transação.
  v_atac := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, confirmation_sent_at)
  VALUES (v_atac, 'verif-' || v_atac || '@teste.invalid', now(), now());
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Atacante', v_tel3, NULL, NULL,
    'verif-conta-8a-' || md5(random()::text), v_atac);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8a (logado, telefone alheio): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel3) THEN
    RAISE EXCEPTION '8a: a ficha com telefone sem prova nasceu ligada à conta de quem agendou';
  END IF;
  IF (SELECT agendado_por FROM appointments WHERE id = v_r.appointment_id) IS DISTINCT FROM v_atac THEN
    RAISE EXCEPTION '8a: agendado_por não é a conta logada (ficha nova sem conta)';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Dona do Telefone', v_tel3, NULL, NULL,
    'verif-conta-8a2-' || md5(random()::text), NULL);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8a: a dona do telefone não agendou: %', v_r.error; END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 8d (rodada r4-3): a mesma conta, com e-mail PROVADO, agenda com o próprio
  -- e-mail e o telefone de outra pessoa: a ligação pelo e-mail (gatilho
  -- zz_brizu_ficha_liga_conta) não liga a ficha, porque a chamada vem do
  -- servidor sem sessão de usuário (como a rota faz). O e-mail tem prova
  -- gravada (20261124002130): com a sessão da conta, o gatilho ligaria.
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
  VALUES (v_atac, 'email', 'verif-' || v_atac || '@teste.invalid');
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Atacante Com E-mail', v_tel9,
    'verif-' || v_atac || '@teste.invalid', NULL,
    'verif-conta-8d-' || md5(random()::text), v_atac);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8d (e-mail provado, telefone alheio): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel9) THEN
    RAISE EXCEPTION '8d: a ficha com o e-mail provado e telefone alheio nasceu ligada à conta';
  END IF;
  -- 20261124003143: sem e-mail gravado, não há origem a marcar
  IF EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND (email IS NOT NULL OR email_informado_pelo_cliente)) THEN
    RAISE EXCEPTION '8d: ficha sem e-mail marcada como e-mail informado pelo cliente';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 8c: telefone CONFIRMADO na conta, até com carimbo de envio, mas sem prova
  -- gravada em private.brizu_cadastro_prova_canal (confirmação automática ou
  -- carimbo antigo: a regra vigente da 20261124002130): a ficha nasce sem conta
  v_nova := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, confirmation_sent_at)
  VALUES (v_nova, '55' || v_tel7, now(), now());
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Auto Confirmada', v_tel7, NULL, NULL,
    'verif-conta-8c-' || md5(random()::text), v_nova);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8c (telefone sem código): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel7) THEN
    RAISE EXCEPTION '8c: telefone sem prova gravada ligou a ficha';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 8 (20261124002250): logado numa conta SEM ficha na loja, com o telefone
  -- PROVADO da própria conta (código recebido: prova gravada para o valor
  -- atual), pedido sem o 55: a ficha criada nasce ligada à conta e o
  -- agendamento aparece para ela pela RLS (o que o /app lê).
  v_nova := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, confirmation_sent_at)
  VALUES (v_nova, '55' || v_tel6, now(), now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (v_nova, 'phone', v_tel6);
  -- 8b: a conta com telefone provado agenda com OUTRO telefone: sem conta
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Para Terceiro', v_tel8, NULL, NULL,
    'verif-conta-8b-' || md5(random()::text), v_nova);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8b (telefone diferente do provado): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel8) THEN
    RAISE EXCEPTION '8b: ficha com telefone diferente do provado nasceu ligada';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Conta Nova', v_tel6, NULL, NULL,
    'verif-conta-8-' || md5(random()::text), v_nova);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '8 (logado, telefone provado): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id = v_nova AND phone = v_tel6) THEN
    RAISE EXCEPTION '8: a ficha criada logado com o telefone provado não nasceu ligada à conta';
  END IF;
  v_appt := v_r.appointment_id;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_nova, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_vistos FROM appointments WHERE id = v_appt;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_vistos <> 1 THEN RAISE EXCEPTION '8: o agendamento não aparece para a conta (RLS: % linhas)', v_vistos; END IF;
  DELETE FROM appointments WHERE id = v_appt;

  -- 9: a mesma conta, que agora já tem ficha na loja, agenda com OUTRO telefone
  -- novo: a ficha nova nasce sem conta (uma ficha por conta por loja)
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Para Outra Pessoa', v_tel4, NULL, NULL,
    'verif-conta-9-' || md5(random()::text), v_nova);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '9 (conta já com ficha): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel4) THEN
    RAISE EXCEPTION '9: a segunda ficha da conta na loja nasceu ligada';
  END IF;
  DELETE FROM appointments WHERE id = v_r.appointment_id;

  -- 10: visitante sem login, telefone novo: a ficha nasce sem conta (como antes)
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Visitante', v_tel5, 'Visitante-' || v_tel5 || '@teste.invalid', NULL,
    'verif-conta-10-' || md5(random()::text), NULL);
  IF NOT coalesce(v_r.ok, false) THEN RAISE EXCEPTION '10 (visitante): %', v_r.error; END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND auth_user_id IS NULL AND phone = v_tel5) THEN
    RAISE EXCEPTION '10: a ficha do visitante nasceu ligada';
  END IF;
  -- 20261124003143: quem digitou o e-mail foi quem agendou
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = v_r.client_id AND email_informado_pelo_cliente
                    AND email = 'visitante-' || v_tel5 || '@teste.invalid') THEN
    RAISE EXCEPTION '10: o e-mail informado no agendamento não ficou marcado como do cliente';
  END IF;

  FOREACH v_f IN ARRAY ARRAY[
    'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
    'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
    'public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid,text,text)'
  ] LOOP
    IF has_function_privilege('anon', v_f, 'execute') OR has_function_privilege('authenticated', v_f, 'execute') THEN
      RAISE EXCEPTION '6: % executável por anon/authenticated', v_f;
    END IF;
    IF NOT has_function_privilege('service_role', v_f, 'execute') THEN
      RAISE EXCEPTION '6: service_role sem EXECUTE em %', v_f;
    END IF;
  END LOOP;

  RAISE NOTICE 'ok: ficha com conta — logada ok; sem login, outra conta, interna e WhatsApp sem prova caem na ficha a conferir; WhatsApp do remetente ok; marcas limpas; ficha existente não recebe nome nem e-mail; logado com telefone sem prova (alheio, sem prova gravada ou com o e-mail provado da conta) a ficha nasce sem conta e a dona agenda; com o telefone provado da conta nasce ligada e o agendamento aparece; segunda ficha da conta e visitante sem conta; logado em ficha sem conta, agendado_por = conta logada (sem login, NULL); permissões só service_role (% horários pulados)', v_n;
END $$;

ROLLBACK;
