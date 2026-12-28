-- Prova da 20261124002930 (pendências da F23, fatia 2 do G0):
--   B1 a irmã marcada sem conta não recusa o número no agendamento pelo link;
--      a marcada COM conta não entrega a ficha dela (3411: a reserva cai numa ficha a conferir);
--   B2 a repetição de uma reserva já gravada com a mesma chave vem antes da
--      recusa por telefone ambíguo no WhatsApp; pedido novo segue recusado;
--   B3 o cadastro por telefone montado por SQL de administrador não prova nem
--      liga; pela conexão do Auth, prova e liga;
--   B4 a pendência de desarme com o telefone da conta ilegível fica marcada
--      para conferência à mão (não some);
--   B5 a prova por SMS não liga sozinha ficha parada há mais de 90 dias;
--   B8 o comentário da função do gatilho a00 diz por que o servidor tira a marca.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.ligado(_ficha uuid) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT auth_user_id FROM public.clients WHERE id = _ficha
$f$;
CREATE FUNCTION pg_temp.prova(_uid uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT valor FROM private.brizu_cadastro_prova_canal WHERE user_id = _uid AND canal = 'phone'
$f$;

-- a loja pronta para agendar do banco de teste (a semente), como em
-- tests/sql/telefone-canonico.sql, e um horário livre
DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int; v_r record; v_ini timestamptz;
BEGIN
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes
    INTO v_loja, v_prof, v_serv, v_dur
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id)
   ORDER BY s.created_at
   LIMIT 1;
  PERFORM pg_temp.confere(v_loja IS NOT NULL, 'sem loja pronta para agendar no banco de teste');
  INSERT INTO ids VALUES ('loja', v_loja), ('prof', v_prof), ('serv', v_serv);
  -- os números desta prova não podem existir antes nessa loja
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja
     AND private.brizu_cadastro_fone_nacional(phone) LIKE '119222230%';
  DELETE FROM public.clients WHERE shop_id = v_loja
     AND regexp_replace(phone, '[^0-9]', '', 'g') IN ('79912223003', '11922220900', '11922223010');
  SET LOCAL session_replication_role = origin;
  FOR v_ini IN
    SELECT g FROM generate_series(
      date_trunc('day', now() + interval '40 days') + interval '9 hours',
      date_trunc('day', now() + interval '43 days') + interval '17 hours',
      interval '15 minutes') g
  LOOP
    SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_ini + make_interval(mins => v_dur), 'Sonda', '11922220900', NULL, NULL,
      'f23-pend-sonda-' || md5(random()::text), NULL);
    EXIT WHEN v_r.ok;
    PERFORM pg_temp.confere(v_r.error IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar'),
      'sonda: erro inesperado ' || coalesce(v_r.error, ''));
  END LOOP;
  PERFORM pg_temp.confere(coalesce(v_r.ok, false), 'nenhum horário livre para a prova');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  CREATE TEMP TABLE horario ON COMMIT DROP AS SELECT v_ini AS ini, v_ini + make_interval(mins => v_dur) AS fim;
END $$;

-- B1. a irmã marcada sem conta não recusa; a marcada com conta não recebe a reserva
DO $$
DECLARE v_m uuid; v_x uuid := gen_random_uuid(); v_r record; h record;
BEGIN
  SELECT * INTO h FROM horario;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_x, 'f23-pend-x-' || v_x || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (pg_temp.id('loja'), 'Irmã marcada', '11922223001', true) RETURNING id INTO v_m;
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao, auth_user_id)
  VALUES (pg_temp.id('loja'), 'Marcada com conta', '11922223002', true, v_x);
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim,
    'Cliente do número antigo', '11922223001', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id IS DISTINCT FROM v_m,
    'B1: a irmã marcada sem conta recusou o número: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim,
    'Intruso', '11922223002', NULL, NULL, NULL, NULL);
  PERFORM pg_temp.confere(v_r.ok AND (SELECT telefone_em_conciliacao AND auth_user_id IS NULL
                                        FROM public.clients WHERE id = v_r.client_id),
    'B1: a reserva sem login caiu na marcada COM conta: ' || coalesce(v_r.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
END $$;

-- B2. WhatsApp: telefone ambíguo (ficha estrangeira marcada de mesmos dígitos)
DO $$
DECLARE v_conv uuid; v_r record; h record; v_chave text := 'f23-pend-chave-' || md5(random()::text);
BEGIN
  SELECT * INTO h FROM horario;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
  VALUES (pg_temp.id('loja'), 'Estrangeira', '+7 991 222 3003', true);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (pg_temp.id('loja'), '5579912223003') RETURNING id INTO v_conv;
  -- pedido novo: recusa por ambiguidade
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Zap', '79912223003', v_conv::text,
    NULL, NULL, 'f23-pend-outra-' || md5(random()::text));
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo',
    'B2: pedido novo com telefone ambíguo não foi recusado: ' || coalesce(v_r.error, 'ok'));
  -- uma reserva gravada nesta loja com a chave (outro telefone, sem ambiguidade)
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim,
    'Reserva com chave', '11922223010', NULL, NULL, v_chave, NULL);
  PERFORM pg_temp.confere(v_r.ok, 'B2: a reserva de referência não entrou: ' || coalesce(v_r.error, ''));
  -- repetição com a mesma chave: vai para a guest (que vê o pedido diferente)
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Zap', '79912223003', v_conv::text,
    NULL, NULL, v_chave);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'idempotency_key_reused',
    'B2: a repetição com a chave de uma reserva gravada caiu na recusa por ambiguidade: ' || coalesce(v_r.error, 'ok'));
  -- reserva cancelada: a chave não abre caminho, a recusa volta
  UPDATE public.appointments SET status = 'canceled'
   WHERE id = (SELECT nullif(response_body ->> 'appointment_id', '')::uuid FROM public.idempotency_keys WHERE key = v_chave);
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Zap', '79912223003', v_conv::text,
    NULL, NULL, v_chave);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo',
    'B2: a chave de uma reserva cancelada pulou a recusa por ambiguidade: ' || coalesce(v_r.error, 'ok'));
  -- reserva apagada: a chave não abre caminho, a recusa volta
  DELETE FROM public.appointments
   WHERE id = (SELECT nullif(response_body ->> 'appointment_id', '')::uuid FROM public.idempotency_keys WHERE key = v_chave);
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Zap', '79912223003', v_conv::text,
    NULL, NULL, v_chave);
  PERFORM pg_temp.confere(v_r.error IS NOT DISTINCT FROM 'telefone_ambiguo',
    'B2: a chave de uma reserva apagada pulou a recusa por ambiguidade: ' || coalesce(v_r.error, 'ok'));
END $$;

-- B3 e B5. cadastro por telefone: só a conexão do Auth prova; ficha parada não liga
DO $$
DECLARE
  v_adm uuid := gen_random_uuid(); v_auth uuid := gen_random_uuid(); v_par uuid := gen_random_uuid();
  v_cadm uuid; v_cauth uuid; v_cpar uuid;
BEGIN
  -- fichas pelo caminho normal (o gatilho registra a criação)
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'B3 admin', '11922223004') RETURNING id INTO v_cadm;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'B3 auth', '11922223005') RETURNING id INTO v_cauth;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'B5 parada', '11922223008') RETURNING id INTO v_cpar;
  UPDATE private.brizu_ficha_criada SET criado_em = now() - interval '91 days' WHERE client_id = v_cpar;
  UPDATE public.clients SET created_at = now() - interval '91 days' WHERE id = v_cpar;
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data) VALUES
    (v_adm, '5511922223004', now() - interval '1 minute', '{"provider":"phone"}'),
    (v_auth, '5511922223005', now() - interval '1 minute', '{"provider":"phone"}'),
    (v_par, '5511922223008', now() - interval '1 minute', '{"provider":"phone"}');
  -- o MESMO padrão montado pelo SQL do painel (superusuário): não vale
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_adm;
  PERFORM pg_temp.confere(pg_temp.ligado(v_cadm) IS NULL AND pg_temp.prova(v_adm) IS NULL,
    'B3: o cadastro por telefone montado por SQL de administrador provou ou ligou');
  -- pela conexão do GoTrue: prova e liga
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id IN (v_auth, v_par);
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(pg_temp.ligado(v_cauth) IS NOT DISTINCT FROM v_auth
                          AND pg_temp.prova(v_auth) IS NOT DISTINCT FROM '11922223005',
    'B3: o cadastro por telefone pela conexão do Auth não provou ou não ligou');
  PERFORM pg_temp.confere(pg_temp.prova(v_par) IS NOT DISTINCT FROM '11922223008'
                          AND pg_temp.ligado(v_cpar) IS NULL,
    'B5: a prova por SMS ligou sozinha a ficha parada há mais de 90 dias');
END $$;

-- B4. pendência de desarme com o telefone da conta ilegível fica marcada
DO $$
DECLARE v_u uuid := gen_random_uuid(); v_marca text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, phone, phone_confirmed_at) VALUES (v_u, '123', now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, valor, marca, desistiu_em, desarme_falhou_em)
  VALUES (v_u, 'phone', '11922223006', 'desarme falhou', now(), now() - interval '1 hour');
  PERFORM private.brizu_cadastro_reprocessar_desarme();
  SELECT marca INTO v_marca FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_u AND canal = 'phone';
  PERFORM pg_temp.confere(v_marca IS NOT DISTINCT FROM 'valor ilegível; conferir à mão',
    'B4: a pendência com telefone ilegível sumiu ou ficou com outra marca: ' || coalesce(v_marca, 'apagada'));
END $$;

-- B8. o comentário diz por que o servidor tira a marca
SELECT pg_temp.confere(
  obj_description('private.brizu_ficha_conciliacao_so_servidor()'::regprocedure, 'pg_proc') LIKE '%service_role%20261124002840%',
  'B8: o comentário da função do gatilho a00 não explica o service_role');

ROLLBACK;
