-- Comprovante por e-mail (20261124003273): o pagamento confirmado e o estorno confirmado entram na fila uma vez
-- só; o destino é quem pagou (agendado_por, senão o e-mail digitado no pagamento, nunca o da ficha); pagamento
-- antigo não dispara; a reserva impede dois envios; anonimizar a ficha apaga a fila.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_conta constant uuid := gen_random_uuid();  -- agendou logada
  v_ana constant uuid := gen_random_uuid();    -- dona da ficha cujo telefone o convidado digitou
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_ag uuid; v_ag2 uuid; v_ag3 uuid;
  v_pg uuid; v_pg2 uuid; v_pg3 uuid; v_antigo uuid;
  v_fila jsonb; v_item jsonb;
  v_ini constant timestamptz := now() + interval '3 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'ce-dona-' || v_dona || '@teste.invalid', now()),
    (v_conta, 'ce-conta-' || v_conta || '@teste.invalid', now()),
    (v_ana, 'ce-ana-' || v_ana || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio CE', 'prova-ce-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id)
  VALUES (v_loja, 'Ana', '11900000203', 'ana-ficha@teste.invalid', v_ana) RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini, v_ini + interval '1 hour', 'confirmed', 80, v_conta) RETURNING id INTO v_ag;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80) RETURNING id INTO v_ag2;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '4 hours', v_ini + interval '5 hours', 'confirmed', 80) RETURNING id INTO v_ag3;
  -- pagamento de antes (já PAID): não entra na fila
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at)
  VALUES (v_loja, v_ag3, v_ficha, 'X', 'Corte', 1000, 'PIX', 'PAID', 'STRIPE', 0, now() - interval '30 days')
  RETURNING id INTO v_antigo;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents)
  VALUES (v_loja, v_ag, v_ficha, 'X', 'Corte', 8000, 'PIX', 'PENDING', 'STRIPE', 0) RETURNING id INTO v_pg;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents)
  VALUES (v_loja, v_ag2, v_ficha, 'X', 'Corte', 3000, 'PIX', 'PENDING', 'STRIPE', 0) RETURNING id INTO v_pg2;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents)
  VALUES (v_loja, v_ag3, v_ficha, 'X', 'Corte', 2000, 'PIX', 'PENDING', 'STRIPE', 0) RETURNING id INTO v_pg3;
  SET LOCAL session_replication_role = origin;

  PERFORM public.brizu_guardar_email_do_pagador(v_pg, 'outro@teste.invalid');
  PERFORM public.brizu_guardar_email_do_pagador(v_pg2, ' Convidado@Teste.invalid ');
  UPDATE public.customer_payments SET status = 'PAID', paid_at = now() WHERE id IN (v_pg, v_pg2, v_pg3);
  UPDATE public.customer_payments SET status = 'PAID' WHERE id = v_pg;   -- aviso repetido

  IF (SELECT count(*) FROM private.brizu_comprovantes_por_email WHERE client_id = v_ficha) <> 3 THEN
    RAISE EXCEPTION 'um por pagamento confirmado, nenhum do antigo';
  END IF;
  v_fila := public.brizu_comprovantes_a_enviar(10);
  IF jsonb_array_length(v_fila) <> 3 THEN RAISE EXCEPTION 'fila: %', v_fila; END IF;
  -- outra rodada ao mesmo tempo não pega os reservados
  IF jsonb_array_length(public.brizu_comprovantes_a_enviar(10)) <> 0 THEN
    RAISE EXCEPTION 'a reserva deveria segurar';
  END IF;
  -- agendado_por vence o e-mail digitado; convidado usa o dele; nunca o da ficha nem o da Ana
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_fila) i
                  WHERE i->>'destino' = 'ce-conta-' || v_conta || '@teste.invalid'
                    AND (i->'comprovante'->>'valor_centavos')::int = 8000)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_fila) i
                  WHERE i->>'destino' = 'convidado@teste.invalid'
                    AND (i->'comprovante'->>'valor_centavos')::int = 3000)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_fila) i
                  WHERE i->>'destino' IS NULL AND (i->'comprovante'->>'valor_centavos')::int = 2000)
     OR v_fila::text LIKE '%ana-%' THEN
    RAISE EXCEPTION 'destinos errados: %', v_fila;
  END IF;

  -- queda entre o envio e o registro: vencida a reserva, volta com a MESMA mensagem gravada
  SELECT i INTO v_item FROM jsonb_array_elements(v_fila) i WHERE i->>'destino' = 'convidado@teste.invalid';
  PERFORM public.brizu_registrar_envio_do_comprovante((v_item->>'id')::uuid, 'tentando', '{"to":"a"}');
  UPDATE private.brizu_comprovantes_por_email SET reservado_ate = now() - interval '1 second' WHERE client_id = v_ficha;
  SELECT i INTO v_item FROM jsonb_array_elements(public.brizu_comprovantes_a_enviar(10)) i
   WHERE i->>'id' = v_item->>'id';
  IF v_item->'mensagem'->>'to' IS DISTINCT FROM 'a' THEN RAISE EXCEPTION 'mensagem gravada: %', v_item; END IF;
  PERFORM public.brizu_registrar_envio_do_comprovante((v_item->>'id')::uuid, 'enviado');
  IF public.brizu_registrar_envio_do_comprovante((v_item->>'id')::uuid, 'tentando', '{}') THEN
    RAISE EXCEPTION 'enviado não volta';
  END IF;
  IF (SELECT mensagem FROM private.brizu_comprovantes_por_email WHERE id = (v_item->>'id')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'a mensagem não fica depois de enviada';
  END IF;

  -- estorno parcial e depois total: uma linha para cada; repetição não duplica
  UPDATE public.customer_payments SET status = 'PARTIALLY_REFUNDED', refunded_cents = 1000 WHERE id = v_pg2;
  UPDATE public.customer_payments SET refunded_cents = 1000 WHERE id = v_pg2;
  UPDATE public.customer_payments SET status = 'REFUNDED', refunded_cents = 3000 WHERE id = v_pg2;
  IF (SELECT array_agg(devolvido_centavos ORDER BY devolvido_centavos)
        FROM private.brizu_comprovantes_por_email WHERE payment_id = v_pg2) <> ARRAY[0, 1000, 3000] THEN
    RAISE EXCEPTION 'linhas do estorno';
  END IF;
  IF (SELECT count(DISTINCT email_do_pagador) FROM private.brizu_comprovantes_por_email WHERE payment_id = v_pg2) <> 1 THEN
    RAISE EXCEPTION 'o estorno vai para quem pagou';
  END IF;

  -- fora do prazo: desiste
  UPDATE private.brizu_comprovantes_por_email
     SET primeira_tentativa_em = now() - interval '24 hours', reservado_ate = NULL
   WHERE payment_id = v_pg;
  UPDATE private.brizu_comprovantes_por_email
     SET confirmado_em = now() - interval '4 days', reservado_ate = NULL
   WHERE payment_id = v_pg3;
  PERFORM public.brizu_comprovantes_a_enviar(10);
  IF (SELECT count(*) FROM private.brizu_comprovantes_por_email
       WHERE payment_id IN (v_pg, v_pg3) AND estado = 'desistido' AND motivo = 'prazo') <> 2 THEN
    RAISE EXCEPTION 'prazo';
  END IF;

  IF has_function_privilege('authenticated', 'public.brizu_comprovantes_a_enviar(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_comprovantes_a_enviar(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'só o servidor lê a fila';
  END IF;

  -- o e-mail que chega depois de "sem destinatário" devolve a linha à fila
  UPDATE private.brizu_comprovantes_por_email SET estado = 'desistido', motivo = 'sem_destinatario'
   WHERE payment_id = v_pg3;
  PERFORM public.brizu_guardar_email_do_pagador(v_pg3, 'tarde@teste.invalid');
  IF NOT EXISTS (SELECT 1 FROM private.brizu_comprovantes_por_email
                  WHERE payment_id = v_pg3 AND estado = 'pendente' AND email_do_pagador = 'tarde@teste.invalid') THEN
    RAISE EXCEPTION 'o e-mail atrasado deveria reabrir';
  END IF;

  -- guarda: enviado ou desistido há mais de 180 dias é apagado
  UPDATE private.brizu_comprovantes_por_email SET created_at = now() - interval '181 days' WHERE payment_id = v_pg;
  PERFORM public.brizu_comprovantes_a_enviar(10);
  IF EXISTS (SELECT 1 FROM private.brizu_comprovantes_por_email WHERE payment_id = v_pg) THEN
    RAISE EXCEPTION 'guarda de 180 dias';
  END IF;

  UPDATE public.clients SET anonimizada_em = now() WHERE id = v_ficha;
  IF EXISTS (SELECT 1 FROM private.brizu_comprovantes_por_email WHERE client_id = v_ficha) THEN
    RAISE EXCEPTION 'anonimizar apaga a fila';
  END IF;
END $$;

ROLLBACK;
