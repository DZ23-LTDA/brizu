-- Comportamento da reserva do WhatsApp no banco EM VIGOR (correção 11). O
-- teste TS (tests/unit/whatsapp-qualquer-integracao.test.ts) usa um dublê da
-- RPC; aqui a própria book_appointment_whatsapp (migração 20261124001450) é
-- executada, com dados criados na transação:
--   - conversa vazia (só espaços): 'conversation_id_required', nada gravado;
--   - reserva nova: a reserva e o marcador WHATSAPP_BOOKING_CREATED (com a
--     conversa na forma canônica, sem espaços, e os dados da reserva gravada)
--     são gravados juntos;
--   - repetição com a mesma chave e o mesmo pedido: a MESMA reserva, sem
--     reserva nem marcador novos;
--   - a mesma chave com outro pedido (outro horário): 'idempotency_key_reused',
--     nada gravado;
--   - ATOMICIDADE: se gravar o marcador falha, a reserva também não fica (nem o
--     registro da chave);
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
  v_fn constant text := 'public.book_appointment_whatsapp(uuid, uuid, uuid, timestamp with time zone, '
    || 'timestamp with time zone, text, text, text, text, text, text, uuid, uuid)';
  v_papel text;
BEGIN
  -- Dados PRÓPRIOS (servem também ao banco descartável do CI, que começa vazio):
  -- loja pronta para reservar, um profissional, um serviço de 30 min e
  -- expediente o dia todo (gatilhos desligados só aqui).
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-wa-reserva-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (v_dona, 'Prova WA reserva', 'prova-wa-reserva-' || replace(v_dona::text, '-', ''), v_tz,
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

  -- repetição (mesma chave, mesmo pedido, outros ids de rastreio — um reenvio
  -- real chega com correlation/request novos): a mesma reserva, nada novo
  SELECT * INTO r2 FROM public.book_appointment_whatsapp(
    v_loja, v_prof, v_serv, v_ini, v_fim, 'Cliente Prova', '11988887777', '  conv-prova  ',
    _idempotency_key => v_chave, _correlation_id => gen_random_uuid(),
    _request_id => gen_random_uuid());
  IF NOT r2.ok OR r2.appointment_id IS DISTINCT FROM r.appointment_id
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1
     OR (SELECT count(*) FROM public.domain_events
          WHERE tenant_id = v_loja AND event_type = 'WHATSAPP_BOOKING_CREATED') <> 1 THEN
    RAISE EXCEPTION 'repetição deveria devolver a mesma reserva sem gravar outra: %', row_to_json(r2);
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
     OR (SELECT count(*) FROM public.appointments WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION 'marcador falhou mas a reserva (ou a chave) ficou gravada';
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
