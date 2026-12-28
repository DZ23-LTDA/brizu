-- Recibo da comanda na conta do cliente (20261124003430):
--   * só a conta que FEZ o agendamento lê; a conta ligada à ficha sem ter agendado (quem herdou o número), outro
--     cliente, a equipe e o anônimo não;
--   * só comanda FECHADA; itens, somas, forma, quem atendeu; devolução desfeita não entra; estornos somados;
--   * não sai nome de cliente, motivo de devolução nem quem registrou;
--   * estabelecimento com plano vencido não esconde o recibo;
--   * número reciclado: recibo de 200 dias. Quem entra na mesma conta nascida do WhatsApp, sem aparelho provado, não lê
--     (20261124003496); a conta NOVA que o código cria depois de 90 dias parados (20261124003378) também não.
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
  v_outra_ficha uuid; v_serv uuid; v_modelo uuid; v_pac uuid; v_ap uuid;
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

  -- mesma conta, aparelho não provado: não lê nem o recibo nem a lista
  PERFORM pg_temp.como(v_wa);
  v_j := public.brizu_meu_recibo(v_velho);
  v_ids := public.brizu_meus_recibos(ARRAY[v_velho]);
  RESET ROLE;
  IF v_j IS NOT NULL OR cardinality(v_ids) <> 0 THEN RAISE EXCEPTION 'ATAQUE: número reciclado leu o recibo antigo'; END IF;
  -- conta nova não lê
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

  -- os itens somam o subtotal (total + desconto) e levam o preço de cada
  IF (SELECT sum((i->>'total_cents')::integer) FROM jsonb_array_elements(v_j->'itens') i)
       <> (v_j->'comanda'->>'total_cents')::integer + (v_j->'comanda'->>'discount_cents')::integer
     OR v_j->'itens'->0->>'unit_price_cents' <> '8000' THEN
    RAISE EXCEPTION 'itens e subtotal não batem: %', v_j;
  END IF;
  -- o pago no local por forma (003465) e a gorjeta (003483), fora do total do serviço
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET payment_method = 'varias' WHERE id = v_k;
  INSERT INTO private.brizu_formas_da_comanda (comanda_id, shop_id, forma, valor_cents)
  VALUES (v_k, v_loja, 'pix', 2500), (v_k, v_loja, 'cash', 1500);
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, pago_online_cents, comanda_id, payment_method,
                                      entry_date)
  VALUES (v_loja, 'income', 7000, 3000, v_k, 'varias', current_date);
  INSERT INTO private.brizu_gorjetas (shop_id, comanda_id, profissional_id, profissional_nome, valor_cents, forma,
                                      registrada_em, devolvida_em, devolvida_forma)
  VALUES (v_loja, v_k, v_prof, 'Ana', 1000, 'pix', now() - interval '1 minute', NULL, NULL),
         (v_loja, v_k, v_prof, 'Bia', 500, 'cash', now(), now(), 'cash');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  v_j := public.brizu_meu_recibo(v_a);
  RESET ROLE;
  IF v_j->'formas' <> '[{"forma": "cash", "centavos": 1500}, {"forma": "pix", "centavos": 2500}]'::jsonb THEN
    RAISE EXCEPTION 'formas erradas: %', v_j->'formas';
  END IF;
  IF v_j->'gorjetas' <> '[{"nome": "Ana", "forma": "pix", "centavos": 1000, "devolvida": false},
                          {"nome": "Bia", "forma": "cash", "centavos": 500, "devolvida": true}]'::jsonb
     OR v_j->'comanda'->>'total_cents' <> '7000' THEN
    RAISE EXCEPTION 'gorjeta errada ou somada ao total: %', v_j;
  END IF;

  -- vale-presente ainda não é forma aceita: a soma recusa e o recibo segue com o que foi pago
  IF private.brizu_soma_das_formas('{"vale": 1000}'::jsonb) IS NOT NULL
     OR private.brizu_soma_das_formas('{"cash": 1500, "vale": 1000}'::jsonb) IS NOT NULL THEN
    RAISE EXCEPTION 'vale-presente passou a ser aceito: provar o recibo com ele';
  END IF;

  -- gorjeta em dinheiro que ficou com o profissional; comanda com pacote; marcado para outra pessoa
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_gorjetas (shop_id, comanda_id, profissional_id, profissional_nome, valor_cents, forma,
                                      registrada_em)
  VALUES (v_loja, v_k, v_prof, 'Caio', 300, 'cash', now() + interval '1 minute');
  INSERT INTO public.services (shop_id, name, price, duration_minutes)
  VALUES (v_loja, 'Barba', 40, 30) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'NOME DE OUTRA PESSOA', '11900000033')
  RETURNING id INTO v_outra_ficha;
  INSERT INTO public.service_packages (shop_id, name, total_sessions)
  VALUES (v_loja, 'Dez barbas', 10) RETURNING id INTO v_modelo;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used)
  VALUES (v_loja, v_outra_ficha, v_modelo, 10, 1) RETURNING id INTO v_pac;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_outra_ficha, now() - interval '3 days', now() - interval '71 hours',
          'completed', 0, v_u1) RETURNING id INTO v_ap;
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (v_ap, v_loja, 'pacote', 'confirmed', 'confirmed', 'equipe',
          jsonb_build_object('client_package_id', v_pac, 'sessions_used', 1, 'total_sessions', 10));
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, payment_method, total_cents, closed_at)
  VALUES (v_loja, v_ap, v_outra_ficha, 'closed', 'cash', 1200, now() - interval '70 hours') RETURNING id INTO v_k2;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_k2, v_loja, 'product', 'Pomada', 400, 3, 1200);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  v_j := public.brizu_meu_recibo(v_a);
  RESET ROLE;
  IF v_j->'gorjetas'->2 IS DISTINCT FROM '{"nome": "Caio", "forma": "cash", "centavos": 300, "devolvida": false}'::jsonb
     OR v_j->'comanda'->>'total_cents' <> '7000' THEN
    RAISE EXCEPTION 'gorjeta em dinheiro errada: %', v_j->'gorjetas';
  END IF;
  PERFORM pg_temp.como(v_u1);
  v_j := public.brizu_meu_recibo(v_ap);
  RESET ROLE;
  IF v_j IS NULL OR v_j->'pacote' <> '{"pacote": "Dez barbas", "servico": "Barba"}'::jsonb
     OR v_j->'itens'->0->>'unit_price_cents' <> '400' OR v_j->'comanda'->>'total_cents' <> '1200'
     OR v_j->'gorjetas' <> '[]'::jsonb OR v_j->'formas' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'recibo com pacote errado: %', v_j;
  END IF;
  -- quem marcou para outra pessoa lê o recibo, sem o nome dela e sem dado de nota fiscal
  IF v_j::text ~* 'NOME DE OUTRA|nota_fiscal|nfse|cpf' THEN
    RAISE EXCEPTION 'o recibo de quem marcou para outra pessoa levou o que não devia: %', v_j;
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
