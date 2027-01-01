-- Comportamento da reserva do WhatsApp no banco EM VIGOR (correção 11). O
-- teste TS (tests/unit/whatsapp-qualquer-integracao.test.ts) usa um dublê da
-- RPC; aqui a própria book_appointment_whatsapp (migração 20261124001450) é
-- executada, com dados criados na transação:
--   - conversa vazia (só espaços): 'conversation_id_required', nada gravado;
--   - reserva nova: a reserva e o marcador WHATSAPP_BOOKING_CREATED (com a
--     conversa na forma canônica, sem espaços, e os dados da reserva gravada)
--     são gravados juntos; o trigger trg_appointment_event grava UMA entrada
--     do outbox por canal (realtime, google_sync, push);
--   - repetição com a mesma chave e o mesmo pedido: a MESMA reserva, sem
--     reserva, marcador nem entrada do outbox novos (emissão única);
--   - a mesma chave com outro pedido (outro horário): 'idempotency_key_reused',
--     nada gravado;
--   - ATOMICIDADE: se gravar o marcador falha, a reserva também não fica (nem o
--     registro da chave);
--   - CHAVE SÓ COM RESERVA VIVA (20261124001760): reserva cancelada, com falta
--     ou apagada -> o MESMO pedido vira reserva NOVA ativa (a chave passa a
--     apontar para ela, com marcador e outbox próprios), sem erro; a reentrega
--     de reserva viva devolve a mesma reserva, nada novo; com a reserva
--     encerrada, a MESMA chave com OUTRO profissional (o "qualquer" do
--     WhatsApp) também reserva — não é idempotency_key_reused; com a reserva
--     viva, continua sendo. A chave é GLOBAL: a de OUTRA loja (reserva viva,
--     cancelada ou apagada) nunca é apagada nem reaproveitada — o pedido da
--     outra loja recebe idempotency_key_reused e a chave segue intacta. Na web
--     (book_appointment_guest_com_reserva), a
--     reserva nova de chave rebindada recebe a retenção de pagamento; a
--     repetição, nem na mesma transação;
--   - só o servidor (service_role) executa.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- Gatilho de teste que faz o marcador falhar quando a conversa é a da prova
-- de atomicidade (criado e desfeito nesta transação).
CREATE FUNCTION public.prova_wa_falhar_marcador() RETURNS trigger
LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.event_type = 'WHATSAPP_BOOKING_CREATED'
     AND NEW.payload ->> 'conversation_id' = 'conv-prova-falha' THEN
    RAISE EXCEPTION 'prova: falha ao gravar o marcador' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$f$;
CREATE TRIGGER prova_wa_falhar_marcador
  BEFORE INSERT ON public.domain_events
  FOR EACH ROW EXECUTE FUNCTION public.prova_wa_falhar_marcador();

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_tz constant text := 'America/Sao_Paulo';
  v_loja uuid;
  v_prof uuid;
  v_serv uuid;
  v_dia timestamp;
  v_ini timestamptz;
  v_fim timestamptz;
  v_chave constant text := 'prova-wa-' || gen_random_uuid();
  v_chave_falha constant text := 'prova-wa-falha-' || gen_random_uuid();
  r record;
  r2 record;
  ev record;
  v_falhou boolean;
  v_outbox uuid[];
  r3 record;
  r4 record;
  v_anterior uuid;
  v_chave_web constant text := 'prova-wa-web-' || gen_random_uuid();
  v_chave_any constant text := 'prova-wa-any-' || gen_random_uuid();
  v_prof2 uuid;
  v_dona2 constant uuid := gen_random_uuid();
  v_loja2 uuid;
  v_prof_b uuid;
  v_serv_b uuid;
  v_chave_x constant text := 'prova-wa-x-' || gen_random_uuid();
  v_corpo jsonb;
  v_fn constant text := 'public.book_appointment_whatsapp(uuid, uuid, uuid, timestamp with time zone, '
    || 'timestamp with time zone, text, text, text, text, text, text, uuid, uuid, text, text)';
  v_papel text;
BEGIN
  -- Dados PRÓPRIOS (servem também ao banco descartável do CI, que começa vazio):
  -- loja pronta para reservar, um profissional, um serviço de 30 min e
  -- expediente o dia todo (gatilhos desligados só aqui).
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-wa-reserva-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova WA reserva', 'prova-wa-reserva-' || replace(v_dona::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active)
  VALUES (v_loja, 'Prova WA reserva', true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_loja, 'Prova WA reserva', 50, 30, true, true)
  RETURNING id INTO v_serv;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  SET LOCAL session_replication_role = origin;

  -- depois de amanhã, 10:00 no fuso da loja
  v_dia := date_trunc('day', now() AT TIME ZONE v_tz) + interval '2 days';
  v_ini := (v_dia + interval '10 hours') AT TIME ZONE v_tz;
  v_fim := v_ini + interval '30 minutes';

  -- conversa vazia: recusada antes de reservar
  SELECT * INTO r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', '   ',
    _idempotency_key => v_chave);
  IF r.ok OR r.error IS DISTINCT FROM 'conversation_id_required' OR r.appointment_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE tenant_id = v_loja) THEN
    RAISE EXCEPTION 'conversa vazia deveria ser recusada sem gravar: %', row_to_json(r);
  END IF;

  -- reserva nova: reserva + marcador juntos, conversa na forma canônica
  SELECT * INTO r FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', '  conv-prova  ',
    _idempotency_key => v_chave);
  IF NOT r.ok OR r.appointment_id IS NULL OR r.error IS NOT NULL THEN
    RAISE EXCEPTION 'reserva nova deveria dar certo: %', row_to_json(r);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.appointments a
     WHERE a.id = r.appointment_id AND a.shop_id = v_loja AND a.professional_id = v_prof
       AND a.service_id = v_serv AND a.starts_at = v_ini AND a.ends_at = v_fim
  ) THEN
    RAISE EXCEPTION 'a reserva gravada deveria ter loja, profissional, serviço e horário do pedido';
  END IF;
  IF (SELECT count(*) FROM public.domain_events
       WHERE tenant_id = v_loja AND event_type = 'WHATSAPP_BOOKING_CREATED') <> 1 THEN
    RAISE EXCEPTION 'deveria haver exatamente um marcador da reserva';
  END IF;
  SELECT * INTO ev FROM public.domain_events
   WHERE tenant_id = v_loja AND event_type = 'WHATSAPP_BOOKING_CREATED';
  IF ev.aggregate_id IS DISTINCT FROM r.appointment_id
     OR ev.aggregate_type IS DISTINCT FROM 'appointment'
     OR ev.idempotency_key IS DISTINCT FROM v_chave
     OR ev.payload ->> 'conversation_id' IS DISTINCT FROM 'conv-prova'
     OR (ev.payload ->> 'appointment_id')::uuid IS DISTINCT FROM r.appointment_id
     OR (ev.payload ->> 'shop_id')::uuid IS DISTINCT FROM v_loja
     OR (ev.payload ->> 'service_id')::uuid IS DISTINCT FROM v_serv
     OR (ev.payload ->> 'professional_id')::uuid IS DISTINCT FROM v_prof
     OR (ev.payload ->> 'starts_at')::timestamptz IS DISTINCT FROM v_ini THEN
    RAISE EXCEPTION 'marcador com dados errados: %', row_to_json(ev);
  END IF;
  -- emissão: uma entrada do outbox por canal, todas do trigger da reserva
  IF (SELECT array_agg(channel::text ORDER BY channel::text) FROM public.outbox_events
       WHERE aggregate_id = r.appointment_id AND event_type = 'APPOINTMENT_CREATED')
     IS DISTINCT FROM ARRAY['google_sync', 'push', 'realtime'] THEN
    RAISE EXCEPTION 'a reserva deveria emitir uma entrada do outbox por canal: %',
      (SELECT array_agg(channel::text) FROM public.outbox_events
        WHERE aggregate_id = r.appointment_id);
  END IF;

  -- o outbox da reserva ANTES da repetição (a repetição não pode mudá-lo)
  v_outbox := (SELECT array_agg(id ORDER BY id) FROM public.outbox_events
                WHERE aggregate_id = r.appointment_id);
  -- repetição (mesma chave, mesmo pedido, outros ids de rastreio — um reenvio
  -- real chega com correlation/request novos): a mesma reserva, nada novo
  SELECT * INTO r2 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', '  conv-prova  ',
    _idempotency_key => v_chave, _correlation_id => gen_random_uuid(),
    _request_id => gen_random_uuid());
  IF NOT r2.ok OR r2.appointment_id IS DISTINCT FROM r.appointment_id
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1
     OR (SELECT count(*) FROM public.domain_events
          WHERE tenant_id = v_loja AND event_type = 'WHATSAPP_BOOKING_CREATED') <> 1
     OR (SELECT array_agg(id ORDER BY id) FROM public.outbox_events
          WHERE aggregate_id = r.appointment_id) IS DISTINCT FROM v_outbox THEN
    RAISE EXCEPTION 'repetição deveria devolver a mesma reserva sem gravar outra: %', row_to_json(r2);
  END IF;

  -- marcador perdido de uma reserva VIVA: a repetição pela RPC o repõe (a
  -- book_appointment_whatsapp grava o marcador também quando devolve a resposta
  -- gravada; ON CONFLICT DO NOTHING) — o app não tem mais reparo próprio
  DELETE FROM public.domain_events
   WHERE aggregate_id = r.appointment_id AND event_type = 'WHATSAPP_BOOKING_CREATED';
  SELECT * INTO r2 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', 'conv-prova',
    _idempotency_key => v_chave);
  IF NOT r2.ok OR r2.appointment_id IS DISTINCT FROM r.appointment_id
     OR (SELECT count(*) FROM public.domain_events
          WHERE aggregate_id = r.appointment_id AND event_type = 'WHATSAPP_BOOKING_CREATED'
            AND payload ->> 'conversation_id' = 'conv-prova') <> 1
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION 'a repetição deveria repor o marcador perdido da reserva viva: %', row_to_json(r2);
  END IF;

  -- a mesma chave com outro pedido (11:00): recusada, nada gravado
  SELECT * INTO r2 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini + interval '1 hour', v_fim + interval '1 hour',
    'Cliente Prova', '11988887777', 'conv-prova', _idempotency_key => v_chave);
  IF r2.ok OR r2.error IS DISTINCT FROM 'idempotency_key_reused'
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION 'a mesma chave com outro pedido deveria ser recusada: %', row_to_json(r2);
  END IF;

  -- ATOMICIDADE: o marcador falha (gatilho de teste) -> a reserva também não fica
  v_falhou := false;
  BEGIN
    PERFORM * FROM public.book_appointment_whatsapp(
      v_loja, v_prof, v_serv, v_ini + interval '2 hours', v_fim + interval '2 hours',
      'Cliente Prova', '11988887777', 'conv-prova-falha', _idempotency_key => v_chave_falha);
  EXCEPTION WHEN raise_exception THEN
    v_falhou := SQLERRM = 'prova: falha ao gravar o marcador';
  END;
  IF NOT v_falhou THEN
    RAISE EXCEPTION 'a falha do marcador deveria subir como erro da reserva';
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointments
              WHERE shop_id = v_loja AND starts_at = v_ini + interval '2 hours')
     OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE key = v_chave_falha)
     OR (SELECT count(*) FROM public.outbox_events o
          JOIN public.appointments a ON a.id = o.aggregate_id WHERE a.shop_id = v_loja) <> 3
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION 'marcador falhou mas a reserva (ou a chave) ficou gravada';
  END IF;

  -- CHAVE SÓ COM RESERVA VIVA: cancelada, com falta e apagada, em sequência
  v_anterior := r.appointment_id;
  FOREACH v_papel IN ARRAY ARRAY['canceled', 'no_show', 'apagada'] LOOP
    IF v_papel = 'apagada' THEN
      DELETE FROM public.appointments WHERE id = v_anterior;
    ELSE
      UPDATE public.appointments SET status = v_papel::public.appointment_status WHERE id = v_anterior;
    END IF;
    SELECT * INTO r3 FROM public.book_appointment_whatsapp(
      v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', 'conv-prova',
      _idempotency_key => v_chave);
    IF NOT r3.ok OR r3.appointment_id IS NULL OR r3.appointment_id = v_anterior
       OR (SELECT status FROM public.appointments WHERE id = r3.appointment_id) IS DISTINCT FROM 'pending'
       OR (SELECT (response_body ->> 'appointment_id')::uuid FROM public.idempotency_keys
            WHERE key = v_chave) IS DISTINCT FROM r3.appointment_id
       OR (SELECT count(*) FROM public.idempotency_keys WHERE key = v_chave) <> 1
       OR (SELECT count(*) FROM public.domain_events
            WHERE aggregate_id = r3.appointment_id AND event_type = 'WHATSAPP_BOOKING_CREATED') <> 1
       OR (SELECT array_agg(channel::text ORDER BY channel::text) FROM public.outbox_events
            WHERE aggregate_id = r3.appointment_id AND event_type = 'APPOINTMENT_CREATED')
          IS DISTINCT FROM ARRAY['google_sync', 'push', 'realtime'] THEN
      RAISE EXCEPTION 'reserva %: o mesmo pedido deveria virar reserva NOVA ativa com a chave, o marcador e o outbox dela: %',
        v_papel, row_to_json(r3);
    END IF;
    -- reentrega da reserva nova (viva): a mesma, nada novo
    v_outbox := (SELECT array_agg(id ORDER BY id) FROM public.outbox_events
                  WHERE aggregate_id = r3.appointment_id);
    SELECT * INTO r4 FROM public.book_appointment_whatsapp(
      v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', 'conv-prova',
      _idempotency_key => v_chave, _correlation_id => gen_random_uuid());
    IF NOT r4.ok OR r4.appointment_id IS DISTINCT FROM r3.appointment_id
       OR (SELECT count(*) FROM public.appointments
            WHERE shop_id = v_loja AND starts_at = v_ini AND status NOT IN ('canceled', 'no_show')) <> 1
       OR (SELECT array_agg(id ORDER BY id) FROM public.outbox_events
            WHERE aggregate_id = r3.appointment_id) IS DISTINCT FROM v_outbox THEN
      RAISE EXCEPTION 'depois da reserva %, a reentrega deveria devolver a reserva nova sem emitir: %',
        v_papel, row_to_json(r4);
    END IF;
    v_anterior := r3.appointment_id;
  END LOOP;

  -- "qualquer profissional": a mesma chave para todos os candidatos; o hash leva
  -- o profissional resolvido. Reserva com o 1º, cancelada; a recompra com o 2º
  -- reserva (a chave sai) — e, com a reserva viva, o 2º recebe reused.
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, active)
  VALUES (v_loja, 'Prova WA reserva', true) RETURNING id INTO v_prof2;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof2, v_serv);
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r3 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini + interval '5 hours', v_fim + interval '5 hours',
    'Cliente Prova', '11988887777', 'conv-prova-any', _idempotency_key => v_chave_any);
  SELECT * INTO r4 FROM public.book_appointment_whatsapp(
    v_loja, v_prof2, v_serv, v_ini + interval '5 hours', v_fim + interval '5 hours',
    'Cliente Prova', '11988887777', 'conv-prova-any', _idempotency_key => v_chave_any);
  IF NOT r3.ok OR r4.ok OR r4.error IS DISTINCT FROM 'idempotency_key_reused' THEN
    RAISE EXCEPTION 'com a reserva viva, a mesma chave com outro profissional deveria ser reused: % / %',
      row_to_json(r3), row_to_json(r4);
  END IF;
  UPDATE public.appointments SET status = 'canceled' WHERE id = r3.appointment_id;
  SELECT * INTO r4 FROM public.book_appointment_whatsapp(
    v_loja, v_prof2, v_serv, v_ini + interval '5 hours', v_fim + interval '5 hours',
    'Cliente Prova', '11988887777', 'conv-prova-any', _idempotency_key => v_chave_any);
  IF NOT r4.ok OR r4.appointment_id = r3.appointment_id
     OR (SELECT professional_id FROM public.appointments WHERE id = r4.appointment_id) IS DISTINCT FROM v_prof2
     OR (SELECT (response_body ->> 'appointment_id')::uuid FROM public.idempotency_keys
          WHERE key = v_chave_any) IS DISTINCT FROM r4.appointment_id THEN
    RAISE EXCEPTION 'recompra do "qualquer" depois do cancelamento deveria reservar com o outro profissional: %',
      row_to_json(r4);
  END IF;

  -- COLISÃO ENTRE LOJAS: a chave é global. Loja B com a mesma chave da loja A
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona2, 'prova-wa-reserva-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova WA reserva B', 'prova-wa-reserva-' || replace(v_dona2::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja2;
  INSERT INTO public.professionals (shop_id, name, active)
  VALUES (v_loja2, 'Prova WA reserva', true) RETURNING id INTO v_prof_b;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_loja2, 'Prova WA reserva', 50, 30, true, true) RETURNING id INTO v_serv_b;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja2, v_prof_b, v_serv_b);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja2, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  SET LOCAL session_replication_role = origin;

  SELECT * INTO r3 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini + interval '7 hours', v_fim + interval '7 hours',
    'Cliente Prova', '11988887777', 'conv-prova-x', _idempotency_key => v_chave_x);
  v_corpo := (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x);
  IF NOT r3.ok OR (v_corpo ->> 'shop_id')::uuid IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION 'a chave nova deveria gravar a loja da reserva: % / %', row_to_json(r3), v_corpo;
  END IF;
  -- reserva da loja A viva, cancelada e apagada: a loja B nunca mexe na chave
  FOREACH v_papel IN ARRAY ARRAY['viva', 'canceled', 'apagada'] LOOP
    IF v_papel = 'canceled' THEN
      UPDATE public.appointments SET status = 'canceled' WHERE id = r3.appointment_id;
    ELSIF v_papel = 'apagada' THEN
      DELETE FROM public.appointments WHERE id = r3.appointment_id;
    END IF;
    SELECT * INTO r4 FROM public.book_appointment_guest(
      v_loja2, v_prof_b, v_serv_b, v_ini + interval '7 hours', v_fim + interval '7 hours',
      'Cliente B', '11966665555', _idempotency_key => v_chave_x);
    IF r4.ok OR r4.error IS DISTINCT FROM 'idempotency_key_reused'
       OR (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x) IS DISTINCT FROM v_corpo
       OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja2) THEN
      RAISE EXCEPTION 'reserva da loja A %: a loja B com a mesma chave deveria receber reused e deixar a chave intacta: %',
        v_papel, row_to_json(r4);
    END IF;
  END LOOP;
  -- nem VENCIDA a chave da loja A é apagada ou reaproveitada pela loja B
  UPDATE public.idempotency_keys SET expires_at = now() - interval '1 second' WHERE key = v_chave_x;
  v_corpo := (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x);
  SELECT * INTO r4 FROM public.book_appointment_guest(
    v_loja2, v_prof_b, v_serv_b, v_ini + interval '7 hours', v_fim + interval '7 hours',
    'Cliente B', '11966665555', _idempotency_key => v_chave_x);
  IF r4.ok OR r4.error IS DISTINCT FROM 'idempotency_key_reused'
     OR (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x) IS DISTINCT FROM v_corpo
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'chave VENCIDA da loja A: a loja B deveria receber reused e deixar a chave intacta: %',
      row_to_json(r4);
  END IF;
  -- chave ANTIGA (sem shop_id) e vencida da loja A: também não serve à loja B
  UPDATE public.idempotency_keys SET response_body = response_body - 'shop_id' WHERE key = v_chave_x;
  v_corpo := (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x);
  SELECT * INTO r4 FROM public.book_appointment_guest(
    v_loja2, v_prof_b, v_serv_b, v_ini + interval '7 hours', v_fim + interval '7 hours',
    'Cliente B', '11966665555', _idempotency_key => v_chave_x);
  IF r4.ok OR r4.error IS DISTINCT FROM 'idempotency_key_reused'
     OR (SELECT response_body FROM public.idempotency_keys WHERE key = v_chave_x) IS DISTINCT FROM v_corpo
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'chave ANTIGA vencida da loja A: a loja B deveria receber reused e deixar a chave intacta: %',
      row_to_json(r4);
  END IF;
  UPDATE public.idempotency_keys
     SET expires_at = now() + interval '1 day',
         response_body = response_body || jsonb_build_object('shop_id', v_loja)
   WHERE key = v_chave_x;

  -- a própria loja A, com a reserva apagada, reserva de novo (a chave registra a loja)
  SELECT * INTO r4 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini + interval '7 hours', v_fim + interval '7 hours',
    'Cliente Prova', '11988887777', 'conv-prova-x', _idempotency_key => v_chave_x);
  IF NOT r4.ok OR r4.appointment_id = r3.appointment_id
     OR (SELECT (response_body ->> 'appointment_id')::uuid FROM public.idempotency_keys
          WHERE key = v_chave_x) IS DISTINCT FROM r4.appointment_id THEN
    RAISE EXCEPTION 'a loja A, com a reserva apagada, deveria reservar de novo: %', row_to_json(r4);
  END IF;

  -- web com cobrança online: a reserva nova de chave rebindada recebe a
  -- retenção de pagamento; a repetição da reserva viva devolve a mesma
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.tenant_payment_accounts (shop_id, stripe_connected_account_id, stripe_status,
                                              card_enabled, pix_enabled, policy_type)
  VALUES (v_loja, 'acct_prova_wa', 'ACTIVE', true, true, 'FULL');
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r3 FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini + interval '3 hours', v_fim + interval '3 hours',
    'Cliente Web', '11977776666', _idempotency_key => v_chave_web);
  IF NOT r3.ok OR (SELECT payment_hold_until FROM public.appointments WHERE id = r3.appointment_id) IS NULL THEN
    RAISE EXCEPTION 'reserva web nova deveria ter a retenção de pagamento: %', row_to_json(r3);
  END IF;
  UPDATE public.appointments SET status = 'canceled' WHERE id = r3.appointment_id;
  SELECT * INTO r4 FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini + interval '3 hours', v_fim + interval '3 hours',
    'Cliente Web', '11977776666', _idempotency_key => v_chave_web);
  IF NOT r4.ok OR r4.appointment_id = r3.appointment_id
     OR (SELECT payment_hold_until FROM public.appointments WHERE id = r4.appointment_id) IS NULL THEN
    RAISE EXCEPTION 'reserva web de chave rebindada deveria ser nova e ter a retenção: %', row_to_json(r4);
  END IF;
  -- a repetição (reserva viva) devolve a mesma e não muda a retenção
  SELECT * INTO r3 FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini + interval '3 hours', v_fim + interval '3 hours',
    'Cliente Web', '11977776666', _idempotency_key => v_chave_web);
  IF NOT r3.ok OR r3.appointment_id IS DISTINCT FROM r4.appointment_id
     OR (SELECT count(*) FROM public.appointments
          WHERE shop_id = v_loja AND starts_at = v_ini + interval '3 hours') <> 2 THEN
    RAISE EXCEPTION 'repetição web da reserva viva deveria devolver a mesma: %', row_to_json(r3);
  END IF;
  -- a repetição, mesmo na MESMA transação que criou a reserva, não mexe na
  -- retenção (sem ela, created_at = now() a confundiria com reserva nova)
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = r4.appointment_id;
  SELECT * INTO r3 FROM public.book_appointment_guest_com_reserva(
    v_loja, v_prof, v_serv, v_ini + interval '3 hours', v_fim + interval '3 hours',
    'Cliente Web', '11977776666', _idempotency_key => v_chave_web);
  IF NOT r3.ok OR r3.appointment_id IS DISTINCT FROM r4.appointment_id
     OR (SELECT payment_hold_until FROM public.appointments WHERE id = r4.appointment_id) IS NOT NULL THEN
    RAISE EXCEPTION 'repetição web na mesma transação não deveria reter o pagamento de novo: %', row_to_json(r3);
  END IF;

  -- só o servidor executa
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel, v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% não pode executar %', v_papel, v_fn;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role deveria executar %', v_fn;
  END IF;

  RAISE NOTICE 'reserva do WhatsApp atômica (comportamento) OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-wa-reserva-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-wa-reserva-%')
     OR EXISTS (SELECT 1 FROM public.professionals WHERE name = 'Prova WA reserva')
     OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE key LIKE 'prova-wa-%')
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'prova_wa_falhar_marcador') THEN
    RAISE EXCEPTION 'a prova da reserva do WhatsApp deixou dados para trás';
  END IF;
END $$;
