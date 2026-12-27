-- Recibo da comanda na conta do cliente (20261124003430):
--   * só a conta que FEZ o agendamento lê; a conta ligada à ficha sem ter agendado (quem herdou o número), outro
--     cliente, a equipe e o anônimo não;
--   * só comanda FECHADA; itens, somas, forma, quem atendeu; devolução desfeita não entra; estornos somados;
--   * não sai nome de cliente, motivo de devolução nem quem registrou;
--   * estabelecimento com plano vencido não esconde o recibo;
--   * número reciclado: recibo de 200 dias. HOJE a conta nascida do WhatsApp é a mesma para o novo dono, e ela lê
--     (furo aberto, registrado aqui). ESPERADO com a 3378: o código cria conta NOVA, que não lê.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();   -- agendou com a conta
  v_herdou constant uuid := gen_random_uuid(); -- ligada à mesma ficha, não agendou
  v_loja uuid; v_prof uuid; v_ficha uuid; v_a uuid; v_aberta uuid; v_k uuid; v_k2 uuid;
  v_j jsonb; v_ids uuid[]; v_quem uuid;
  v_wa constant uuid := gen_random_uuid();   -- conta nascida do WhatsApp, número parado há 200 dias
  v_nova constant uuid := gen_random_uuid(); -- a conta que a 3378 deve abrir para o novo dono
  v_velho uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'rec-' || v_dona || '@teste.invalid'),
    (v_u1, 'rec-' || v_u1 || '@teste.invalid'),
    (v_herdou, 'rec-' || v_herdou || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug, plan_status, ramos)
  VALUES (v_dona, 'Estúdio do Recibo', 'prova-recibo-' || replace(v_dona::text, '-', ''), 'canceled', ARRAY['barbearia'])
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Ana', true) RETURNING id INTO v_prof;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_loja, 'NOME DO CLIENTE', '11900000031', v_herdou, v_herdou) RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, gen_random_uuid(), v_ficha, now() - interval '2 days', now() - interval '47 hours',
          'completed', 80, v_u1) RETURNING id INTO v_a;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, gen_random_uuid(), v_ficha, now() - interval '1 day', now() - interval '23 hours',
          'completed', 80, v_u1) RETURNING id INTO v_aberta;
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, status, payment_method,
                               total_cents, discount_cents, pago_online_cents, closed_at)
  VALUES (v_loja, v_a, v_ficha, v_prof, 'closed', 'pix', 7000, 1000, 3000, now() - interval '46 hours')
  RETURNING id INTO v_k;
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, total_cents)
  VALUES (v_loja, v_aberta, v_ficha, 'open', 8000) RETURNING id INTO v_k2;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_k, v_loja, 'service', 'Corte', 8000, 1, 8000);
  INSERT INTO private.brizu_devolucoes_de_balcao
    (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, motivo, feita_por, feita_em, desfeita_em)
  VALUES
    (gen_random_uuid(), v_loja, v_k, gen_random_uuid(), gen_random_uuid(), 500, 'cash', 'MOTIVO INTERNO', v_dona, now(), NULL),
    (gen_random_uuid(), v_loja, v_k, gen_random_uuid(), gen_random_uuid(), 900, 'cash', 'desfeita', v_dona, now(), now());
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at)
  VALUES (v_loja, v_a, v_ficha, 'NOME DO CLIENTE', 'Corte', 3000, 'PIX', 'PARTIALLY_REFUNDED', 'STRIPE', 700, now());
  INSERT INTO auth.users (id, email) VALUES
    (v_wa, 'wa_11900000032@dz23.local'), (v_nova, 'rec-' || v_nova || '@teste.invalid');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, gen_random_uuid(), v_ficha, now() - interval '200 days', now() - interval '199 days',
          'completed', 80, v_wa) RETURNING id INTO v_velho;
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, total_cents, closed_at)
  VALUES (v_loja, v_velho, v_ficha, 'closed', 8000, now() - interval '199 days');
  SET LOCAL session_replication_role = origin;

  -- HOJE: o banco não distingue o novo dono do antigo quando a conta é a mesma. Se uma barreira entrar no banco,
  -- esta afirmação falha: trocar por "não lê".
  PERFORM pg_temp.como(v_wa);
  v_j := public.brizu_meu_recibo(v_velho);
  RESET ROLE;
  IF v_j IS NULL THEN RAISE EXCEPTION 'número reciclado: o furo mudou; atualizar a prova'; END IF;
  -- ESPERADO com a 3378: conta nova não lê
  PERFORM pg_temp.como(v_nova);
  v_j := public.brizu_meu_recibo(v_velho);
  v_ids := public.brizu_meus_recibos(ARRAY[v_velho]);
  RESET ROLE;
  IF v_j IS NOT NULL OR cardinality(v_ids) <> 0 THEN RAISE EXCEPTION 'conta nova leu o recibo antigo'; END IF;

  PERFORM pg_temp.como(v_u1);
  v_j := public.brizu_meu_recibo(v_a);
  v_ids := public.brizu_meus_recibos(ARRAY[v_a, v_aberta]);
  RESET ROLE;
  IF v_j IS NULL THEN RAISE EXCEPTION 'quem agendou não recebeu o recibo (plano vencido não pode esconder)'; END IF;
  IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN RAISE EXCEPTION 'lista de recibos errada: %', v_ids; END IF;
  IF v_j->'comanda'->>'total_cents' <> '7000' OR v_j->'comanda'->>'pago_online_cents' <> '3000'
     OR v_j->'comanda'->>'discount_cents' <> '1000' OR v_j->'comanda'->>'profissional' <> 'Ana'
     OR v_j->'itens'->0->>'name' <> 'Corte' OR v_j->>'estornado_cents' <> '700'
     OR v_j->'devolucoes' <> '[{"centavos": 500, "forma": "cash"}]'::jsonb THEN
    RAISE EXCEPTION 'recibo com conteúdo errado: %', v_j;
  END IF;
  IF v_j::text ~ 'NOME DO CLIENTE|MOTIVO INTERNO|feita_por|motivo' OR position(v_dona::text IN v_j::text) > 0 THEN
    RAISE EXCEPTION 'o recibo entregou dado de cliente ou da equipe: %', v_j;
  END IF;

  -- quem não agendou não lê, nem ligado à ficha, nem a equipe
  FOREACH v_quem IN ARRAY ARRAY[v_herdou, v_dona, gen_random_uuid()] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_meu_recibo(v_a);
    v_ids := public.brizu_meus_recibos(ARRAY[v_a]);
    RESET ROLE;
    IF v_j IS NOT NULL OR cardinality(v_ids) <> 0 THEN RAISE EXCEPTION 'leu o recibo de outra conta'; END IF;
  END LOOP;
  PERFORM pg_temp.como(v_u1);
  v_j := public.brizu_meu_recibo(v_aberta);
  RESET ROLE;
  IF v_j IS NOT NULL THEN RAISE EXCEPTION 'comanda aberta virou recibo'; END IF;

  IF has_function_privilege('anon', 'public.brizu_meu_recibo(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_meus_recibos(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'anônimo não pode ler recibo';
  END IF;
END $$;

ROLLBACK;
