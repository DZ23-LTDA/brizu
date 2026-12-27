-- F26, etapa 5 (migração 20261124002450): a Sofia (service_role) numa loja
-- somente leitura recebe 'shop_read_only', e a garantia continua sendo o gatilho
-- brizu_agenda_exige_plano (20261124001340). Com dados criados na transação:
--   1. loja ativa (em teste): a Sofia remarca e marca (com e sem profissional);
--   2. loja somente leitura (suspensa; só vencida, ela remarcaria o que já existe,
--      20261124003389): remarcar, marcar pela
--      reserva da mensagem e o "qualquer profissional" recusam com
--      'shop_read_only', sem gravar nada; cancelar continua livre (a regra da
--      cancel_appointment da 20261124002330, que não tem portão de escrita);
--   3. sem o código novo, o gatilho ainda barra: o UPDATE e o INSERT diretos
--      com o papel da Sofia falham com 'plan_no_agenda';
--   4. o WHEN OTHERS não engole o erro do gatilho: um gatilho de teste que
--      levanta o mesmo 'plan_no_agenda' no UPDATE da remarcação sai
--      'shop_read_only' (na marcação, o item 2 já passa pelo gatilho real).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local:
--   npm run test:db-local
\set ON_ERROR_STOP 1
BEGIN;

-- gatilho de teste (item 4): levanta o erro do gatilho do plano para o
-- atendimento marcado em prova.sofia_ro_apt
CREATE FUNCTION public.prova_sofia_ro_gatilho() RETURNS trigger
LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.id = (nullif(current_setting('prova.sofia_ro_apt', true), ''))::uuid THEN
    RAISE EXCEPTION 'plan_no_agenda' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$f$;
CREATE TRIGGER prova_sofia_ro_gatilho
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.prova_sofia_ro_gatilho();

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid();
  v_serv uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid();
  v_apt uuid := gen_random_uuid();
  v_apt2 uuid := gen_random_uuid();
  v_conv uuid;
  v_msg1 uuid;
  v_msg2 uuid;
  v_exec uuid := gen_random_uuid();
  -- daqui a 3 dias, no relógio da loja (aberta o dia todo: o expediente não entra)
  v_dia timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                        + interval '3 days') AT TIME ZONE 'America/Sao_Paulo';
  v_r record;
  v_n integer;
  v_barrou boolean;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'sofia-ro-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'Sofia somente leitura', 'sofia-ro-' || v_loja, 'America/Sao_Paulo',
          now() + interval '20 days', true, 'Prova');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_prof, v_loja, 'P1', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (v_serv, v_loja, 'Corte', 50, 30, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559401');
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_apt, v_loja, v_prof, v_serv, v_cli, v_dia + interval '9 hours', v_dia + interval '9 hours 30 minutes', 'confirmed', 50),
         (v_apt2, v_loja, v_prof, v_serv, v_cli, v_dia + interval '15 hours', v_dia + interval '15 hours 30 minutes', 'confirmed', 50);
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '11955559401') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conv, v_loja, 'inbound', 'pode marcar às 11') RETURNING id INTO v_msg1;
  SET LOCAL session_replication_role = origin;

  -- a Sofia: papel service_role da API (o gatilho do plano vale para ela)
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1. loja ativa (em teste)
  IF NOT private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'a loja em teste devia ter o recurso agenda';
  END IF;
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_prof, v_dia + interval '10 hours', v_dia + interval '10 hours 30 minutes');
  IF NOT v_r.ok THEN
    RAISE EXCEPTION 'loja ativa: a Sofia devia remarcar (%)', v_r.error;
  END IF;
  SELECT * INTO v_r FROM public.sofia_reservar_por_mensagem(v_msg1, v_exec, v_loja, v_prof, v_serv, v_cli,
    v_dia + interval '11 hours', v_dia + interval '11 hours 30 minutes', 50, NULL, NULL, false);
  IF NOT v_r.ok THEN
    RAISE EXCEPTION 'loja ativa: a Sofia devia marcar (%)', v_r.erro;
  END IF;
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli,
    v_dia + interval '12 hours', v_dia + interval '12 hours 30 minutes', 50, NULL);
  IF NOT v_r.ok THEN
    RAISE EXCEPTION 'loja ativa: o qualquer profissional devia marcar (%)', v_r.error;
  END IF;

  -- 2. loja somente leitura: suspensa pela plataforma
  UPDATE public.shops SET suspensa_em = now(), plan_status = 'canceled', trial_ends_at = now() - interval '1 day' WHERE id = v_loja;
  IF private.brizu_recurso_liberado(v_loja, 'agenda') THEN
    RAISE EXCEPTION 'a loja suspensa não devia ter o recurso agenda';
  END IF;
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_prof, v_dia + interval '13 hours', v_dia + interval '13 hours 30 minutes');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'somente leitura: a remarcação devia recusar com shop_read_only (%, %)', v_r.ok, v_r.error;
  END IF;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_apt) <> v_dia + interval '10 hours' THEN
    RAISE EXCEPTION 'somente leitura: o atendimento não podia mudar de horário';
  END IF;
  -- a marcação recusa LOGO, antes do Google: com um evento do Google no horário,
  -- a loja somente leitura ouve 'shop_read_only', nunca 'conflito_google' (a
  -- Sofia não pergunta ao cliente sobre um horário que o banco recusaria)
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time, source, synced_at)
    VALUES (v_prof, v_dia + interval '15 hours', v_dia + interval '16 hours', 'google', now());
  SELECT * INTO v_r FROM public.book_appointment_admin(v_loja, v_prof, v_serv, v_cli,
    v_dia + interval '15 hours', v_dia + interval '15 hours 30 minutes', 50, NULL, false, false);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'somente leitura: a marcação devia recusar logo com shop_read_only, antes do Google (%, %)', v_r.ok, v_r.error;
  END IF;
  -- claims sem "role" (sem papel da API) a remarcação é recusada por vínculo: a
  -- conferência de service_role é fechada na dúvida (antes o nulo a pulava)
  PERFORM set_config('request.jwt.claims', '{}', true);
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_prof, v_dia + interval '13 hours', v_dia + interval '13 hours 30 minutes');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'not_authorized' THEN
    RAISE EXCEPTION 'claims sem papel: a remarcação devia recusar com not_authorized (%, %)', v_r.ok, v_r.error;
  END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- outra conversa: na mesma, as duas mensagens têm o mesmo horário (mesma
  -- transação) e uma passaria por "superada" pela outra
  SET LOCAL session_replication_role = replica;
  WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone)
             VALUES (v_loja, '11955559402') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    SELECT c.id, v_loja, 'inbound', 'e às 14?' FROM c RETURNING id INTO v_msg2;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.sofia_reservar_por_mensagem(v_msg2, gen_random_uuid(), v_loja, v_prof, v_serv, v_cli,
    v_dia + interval '14 hours', v_dia + interval '14 hours 30 minutes', 50, NULL, NULL, false);
  IF v_r.ok OR v_r.erro IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'somente leitura: a reserva da Sofia devia recusar com shop_read_only (%, %)', v_r.ok, v_r.erro;
  END IF;
  SELECT count(*) INTO v_n FROM public.sofia_reserva_da_mensagem WHERE message_id = v_msg2;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'somente leitura: a reserva recusada não podia deixar marcador (%)', v_n;
  END IF;
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli,
    v_dia + interval '16 hours', v_dia + interval '16 hours 30 minutes', 50, NULL);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'somente leitura: o qualquer profissional devia recusar com shop_read_only (%, %)', v_r.ok, v_r.error;
  END IF;
  SELECT count(*) INTO v_n FROM public.appointments
   WHERE shop_id = v_loja AND starts_at IN (v_dia + interval '14 hours', v_dia + interval '16 hours');
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'somente leitura: nenhuma marcação podia ficar (%)', v_n;
  END IF;
  -- cancelar continua livre (como para o cliente na 20261124002330)
  SELECT * INTO v_r FROM public.cancel_appointment(v_apt2, 'prova');
  IF NOT v_r.ok THEN
    RAISE EXCEPTION 'somente leitura: a Sofia devia continuar cancelando (%)', v_r.error;
  END IF;

  -- 3. sem o código novo, o gatilho do plano barra a escrita direta da Sofia
  v_barrou := false;
  BEGIN
    UPDATE public.appointments SET starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour'
     WHERE id = v_apt;
  EXCEPTION WHEN raise_exception THEN
    v_barrou := SQLERRM = 'plan_no_agenda';
  END;
  IF NOT v_barrou THEN
    RAISE EXCEPTION 'o gatilho do plano devia barrar o UPDATE direto da Sofia';
  END IF;
  v_barrou := false;
  BEGIN
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_prof, v_serv, v_cli, v_dia + interval '17 hours', v_dia + interval '17 hours 30 minutes', 'confirmed', 50);
  EXCEPTION WHEN raise_exception THEN
    v_barrou := SQLERRM = 'plan_no_agenda';
  END;
  IF NOT v_barrou THEN
    RAISE EXCEPTION 'o gatilho do plano devia barrar o INSERT direto da Sofia';
  END IF;

  -- 4. o WHEN OTHERS da remarcação não engole o erro do gatilho: loja ativa de
  -- novo (passa nas duas checagens), e o gatilho de teste levanta o mesmo erro
  -- no UPDATE
  UPDATE public.shops SET suspensa_em = NULL, plan_status = 'active', trial_ends_at = now() + interval '20 days' WHERE id = v_loja;
  PERFORM set_config('prova.sofia_ro_apt', v_apt::text, true);
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_prof, v_dia + interval '18 hours', v_dia + interval '18 hours 30 minutes');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'o erro do gatilho na remarcação devia sair shop_read_only, não %', v_r.error;
  END IF;
  PERFORM set_config('prova.sofia_ro_apt', '', true);

  RAISE NOTICE 'ok: Sofia em loja somente leitura (remarcar, marcar e qualquer profissional recusam; cancelar livre; gatilho barra; WHEN OTHERS não engole)';
END $$;

ROLLBACK;
