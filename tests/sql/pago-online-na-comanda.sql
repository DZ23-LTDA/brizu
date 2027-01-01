-- O que já foi pago online desconta na comanda (migração 20261124003149), pela API de verdade (roda como
-- supabase_admin; ver scripts/test-db-local.mjs).
--   sinal de 20 num serviço de 50: a receita é 50 numa linha só, com 20 online, nas duas ordens, e o caixa
--     espera 30 em dinheiro;
--   devolvido e devolução pedida não descontam; contestado desconta e avisa; pagar no local não conta; dois pagamentos somam;
--   pago todo online: fecha sem escolher a forma, vira 'online' e não entra na sessão do caixa;
--   pago a mais e desconto de 100%: a sobra volta no retorno e nunca vira receita;
--   valor diferente do que a tela mostrou, ou tela antiga que não o manda: recusa, sem fechar nem gastar o cupom;
--   comanda só com produto não usa o sinal; a recepção lê os centavos, o profissional não;
--   cancelar e falta: a comanda só com o serviço sai junto, com produto fica;
--   pagamentos por forma separa as partes; "qualquer profissional" conta o dia da loja.
-- Fechar e devolver ao mesmo tempo está em tests/sql/receita-do-atendimento-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;

-- valor:online:forma:no caixa, por linha do livro do atendimento
CREATE FUNCTION pg_temp.livro(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(f.amount_cents || ':' || f.pago_online_cents || ':' || coalesce(f.payment_method, '-')
           || ':' || (f.cash_session_id IS NOT NULL)::text, ',' ORDER BY f.amount_cents), 'nada')
    FROM public.finance_entries f
   WHERE f.appointment_id = pg_temp.id(_nome) OR f.comanda_id = pg_temp.id('c:' || _nome)
$f$;
CREATE FUNCTION pg_temp.paga(_nome text, _valor integer, _status text DEFAULT 'PAID', _devolvido integer DEFAULT 0, _prov text DEFAULT 'STRIPE')
RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.customer_payments
    (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), pg_temp.id(_nome), pg_temp.id('cliente'), _valor, 0, _devolvido,
          CASE _prov WHEN 'LOCAL' THEN 'LOCAL' ELSE 'CARD' END, _status, _prov, 'pi_prova' || replace(gen_random_uuid()::text, '-', ''))
  RETURNING id
$f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid(); v_rec uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_prof uuid; v_serv uuid; v_caixa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-online-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_rec]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Online', 'prova-online-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_ana, 'professional'), (v_loja, v_rec, 'reception') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000077') RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 60, 30) RETURNING id INTO v_serv;
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES (v_loja, v_dona, 1000, 'open')
  RETURNING id INTO v_caixa;
  INSERT INTO ids VALUES ('dona', v_dona), ('ana', v_ana), ('recepcao', v_rec), ('loja', v_loja), ('cliente', v_cli),
    ('prof', v_prof), ('serv', v_serv), ('caixa', v_caixa);
END $$;

CREATE FUNCTION pg_temp.agenda(_nome text, _ini timestamptz, _preco numeric DEFAULT 50, _situacao text DEFAULT 'confirmed')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v, pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('serv'),
          _ini, _ini + interval '1 minute', _preco, _situacao::public.appointment_status);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v);
  RETURN v;
END $f$;
-- conclui como o servidor (service_role): é o único que pode (setAppointmentStatusServer)
CREATE FUNCTION pg_temp.conclui(_nome text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  PERFORM public.complete_appointment_with_consumption(pg_temp.id(_nome), pg_temp.id('dona'));
  RESET ROLE;
END $f$;
-- abre (pela API, como a dona) a comanda do atendimento e guarda o id como 'c:<nome>'
CREATE FUNCTION pg_temp.abre(_nome text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id(_nome));
  RESET ROLE;
  IF r.ok THEN INSERT INTO ids VALUES ('c:' || _nome, r.comanda_id) ON CONFLICT DO NOTHING; END IF;
  RETURN coalesce(r.situacao, r.reason) || ':' || coalesce((r.comanda_id = pg_temp.id('c:' || _nome))::text, '-');
END $f$;
-- fecha como a recepção, que é quem cobra: ok:total:online:sobra:motivo
CREATE FUNCTION pg_temp.fecha(_nome text, _forma text, _desconto integer DEFAULT 0, _esperado integer DEFAULT NULL, _cupom text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja'), pg_temp.id('c:' || _nome), _forma, _desconto, _cupom,
    NULL, _esperado);
  RESET ROLE;
  RETURN r.ok || ':' || r.total_cents || ':' || r.pago_online_cents || ':' || r.sobra_online_cents || ':' || coalesce(r.reason, '-');
END $f$;
CREATE FUNCTION pg_temp.tela(_nome text, _quem text DEFAULT 'recepcao') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT * INTO r FROM public.brizu_pago_online_da_comanda(pg_temp.id('loja'), pg_temp.id('c:' || _nome));
  RESET ROLE;
  RETURN r.pago_cents || ':' || r.contestado;
END $f$;
CREATE FUNCTION pg_temp.igual(_veio text, _esperado text, _msg text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere(_veio IS NOT DISTINCT FROM _esperado, _msg || ': esperado ' || _esperado || ', veio ' || coalesce(_veio, 'nulo'))
$f$;

-- 1) cobrar e depois concluir; o caixa espera 1000 de abertura + 3000
DO $$
BEGIN
  PERFORM pg_temp.agenda('a1', '2026-10-10 15:00-03');
  PERFORM pg_temp.paga('a1', 2000);
  PERFORM pg_temp.abre('a1');
  PERFORM pg_temp.igual(pg_temp.tela('a1'), '2000:false', 'a recepção vê o pago online');
  PERFORM pg_temp.igual(pg_temp.fecha('a1', 'cash', 0, 2000), 'true:5000:2000:0:-', 'fechar com sinal');
  PERFORM pg_temp.igual(pg_temp.livro('a1'), '5000:2000:cash:true', 'uma receita de 50 com 20 online');
  PERFORM pg_temp.conclui('a1');
  PERFORM pg_temp.igual(pg_temp.livro('a1'), '5000:2000:cash:true', 'concluir depois não muda');
  PERFORM pg_temp.igual((SELECT pago_online_cents || ':' || total_cents || ':' || payment_method FROM public.comandas
    WHERE id = pg_temp.id('c:a1')), '2000:5000:cash', 'a comanda guarda a parte online');
  PERFORM pg_temp.igual(private.brizu_esperado_do_caixa(pg_temp.id('caixa'))::text, '4000', 'o caixa espera só o dinheiro');
END $$;

-- 2) concluir e depois cobrar em Pix: a mesma linha; o caixa não muda
DO $$
BEGIN
  PERFORM pg_temp.agenda('a2', '2026-10-11 15:00-03');
  PERFORM pg_temp.paga('a2', 2000);
  PERFORM pg_temp.conclui('a2');
  PERFORM pg_temp.igual(pg_temp.livro('a2'), '5000:2000:-:false', 'a conclusão grava a parte online');
  PERFORM pg_temp.abre('a2');
  PERFORM pg_temp.igual(pg_temp.fecha('a2', 'pix', 500, 2000), 'true:4500:2000:0:-', 'fechar com desconto');
  PERFORM pg_temp.igual(pg_temp.livro('a2'), '4500:2000:pix:true', 'a comanda assume a linha');
  PERFORM pg_temp.igual(private.brizu_esperado_do_caixa(pg_temp.id('caixa'))::text, '4000', 'Pix não muda a gaveta');
END $$;

-- 3) o que vale
DO $$
DECLARE v_pag uuid;
BEGIN
  PERFORM pg_temp.agenda('b1', '2026-10-12 15:00-03');
  PERFORM pg_temp.abre('b1');
  PERFORM pg_temp.igual(pg_temp.tela('b1'), '0:false', 'sem pagamento');
  v_pag := pg_temp.paga('b1', 2000);
  PERFORM pg_temp.paga('b1', 1000, 'PARTIALLY_REFUNDED', 400);
  PERFORM pg_temp.paga('b1', 900, 'PAID', 0, 'LOCAL');
  PERFORM pg_temp.paga('b1', 900, 'PENDING');
  PERFORM pg_temp.paga('b1', 900, 'REFUNDED', 900);
  PERFORM pg_temp.igual(pg_temp.tela('b1'), '2600:false', 'soma os dois pagos, menos o devolvido');
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key)
  VALUES (v_pag, pg_temp.id('loja'), 1500, 'RESERVED', 'prova-' || v_pag), (v_pag, pg_temp.id('loja'), 300, 'FAILED', 'prova2-' || v_pag);
  PERFORM pg_temp.igual(pg_temp.tela('b1'), '1100:false', 'a devolução pedida já não vale; a que falhou volta a valer');
  UPDATE public.customer_payments SET status = 'CHARGEBACK' WHERE id = v_pag;
  PERFORM pg_temp.igual(pg_temp.tela('b1'), '1100:true', 'contestado continua valendo e avisa (20261124003310)');
  PERFORM pg_temp.igual(pg_temp.fecha('b1', 'credit'), 'false:0:1100:0:pago_online_mudou', 'a tela antiga, que mostrou o total cheio, não fecha');
  PERFORM pg_temp.igual(pg_temp.fecha('b1', 'credit', 0, 1100), 'true:5000:1100:0:-', 'fecha com o que ainda vale');
END $$;

-- 4) pago todo online: sem forma, fora do caixa; e a conclusão sozinha
DO $$
BEGIN
  PERFORM pg_temp.agenda('c1', '2026-10-13 15:00-03');
  PERFORM pg_temp.abre('c1');
  PERFORM pg_temp.igual(pg_temp.fecha('c1', NULL), 'false:0:0:0:forma_de_pagamento_invalida', 'sem forma e sem online não fecha');
  PERFORM pg_temp.igual(pg_temp.fecha('c1', 'online'), 'false:0:0:0:forma_de_pagamento_invalida', 'online não se escolhe');
  PERFORM pg_temp.paga('c1', 5000);
  PERFORM pg_temp.igual(pg_temp.fecha('c1', NULL, 0, 5000), 'true:5000:5000:0:-', 'coberto: fecha sem forma');
  PERFORM pg_temp.igual(pg_temp.livro('c1'), '5000:5000:online:false', 'nada passou pelo caixa');
  PERFORM pg_temp.agenda('c2', '2026-10-13 16:00-03');
  PERFORM pg_temp.paga('c2', 6000);
  PERFORM pg_temp.conclui('c2');
  PERFORM pg_temp.igual(pg_temp.livro('c2'), '5000:5000:online:false', 'concluir pago a mais: a receita é o preço');
  PERFORM pg_temp.abre('c2');
  PERFORM pg_temp.igual(pg_temp.fecha('c2', 'cash', 0, 6000), 'true:5000:5000:1000:-', 'a sobra volta no retorno');
  PERFORM pg_temp.igual(private.brizu_esperado_do_caixa(pg_temp.id('caixa'))::text, '4000', 'o caixa não espera o que foi online');
END $$;

-- 5) desconto de 100% com sinal: sem receita, tudo é sobra. E sem forma quando ainda falta: desfaz inteiro
DO $$
BEGIN
  PERFORM pg_temp.agenda('d1', '2026-10-14 15:00-03');
  PERFORM pg_temp.paga('d1', 2000);
  PERFORM pg_temp.abre('d1');
  BEGIN
    PERFORM pg_temp.fecha('d1', NULL, 0, 2000);
    RAISE EXCEPTION 'FALHOU: fechou faltando 30 sem forma de pagamento';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.fecha('d1', NULL, 5000, 2000), 'true:0:0:2000:-', '100% com sinal');
  PERFORM pg_temp.igual(pg_temp.livro('d1'), 'nada', 'a sobra não vira receita');
END $$;

-- 6) mudou desde que a tela leu: recusa antes do cupom
DO $$
DECLARE v_usos integer;
BEGIN
  INSERT INTO public.coupons (shop_id, code, kind, value, active)
  VALUES (pg_temp.id('loja'), 'PROVA10', 'percent', 10, true);
  PERFORM pg_temp.agenda('e1', '2026-10-15 15:00-03');
  PERFORM pg_temp.paga('e1', 2000);
  PERFORM pg_temp.abre('e1');
  PERFORM pg_temp.igual(pg_temp.fecha('e1', 'cash', 0, 0, 'PROVA10'), 'false:0:2000:0:pago_online_mudou', 'a tela não sabia do sinal');
  SELECT used_count INTO v_usos FROM public.coupons WHERE shop_id = pg_temp.id('loja') AND code = 'PROVA10';
  PERFORM pg_temp.igual(v_usos::text, '0', 'o cupom não foi gasto');
  PERFORM pg_temp.igual((SELECT status FROM public.comandas WHERE id = pg_temp.id('c:e1')), 'open', 'a comanda segue aberta');
  PERFORM pg_temp.igual(pg_temp.fecha('e1', 'cash', 0, 2000, 'PROVA10'), 'true:4500:2000:0:-', 'com o valor certo fecha com o cupom');
END $$;

-- 7) só com produto: o sinal é do serviço
DO $$
BEGIN
  PERFORM pg_temp.agenda('f1', '2026-10-16 15:00-03');
  PERFORM pg_temp.paga('f1', 2000);
  PERFORM pg_temp.abre('f1');
  UPDATE public.comanda_items SET kind = 'product', service_id = NULL WHERE comanda_id = pg_temp.id('c:f1');
  PERFORM pg_temp.igual(pg_temp.fecha('f1', 'pix', 0, 0), 'true:5000:0:0:-', 'produto não usa o sinal');
  PERFORM pg_temp.conclui('f1');
  PERFORM pg_temp.igual(pg_temp.livro('f1'), '5000:0:pix:true,5000:2000:-:false', 'o sinal fica com o atendimento');
END $$;

-- 8) quem lê, e o que a API não grava
DO $$
DECLARE v_recusou integer := 0; v_sql text;
BEGIN
  BEGIN PERFORM pg_temp.tela('a1', 'ana'); EXCEPTION WHEN insufficient_privilege THEN v_recusou := 1; END;
  RESET ROLE;
  PERFORM pg_temp.igual(v_recusou::text, '1', 'o profissional não lê o pago online');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, pago_online_cents, created_by)
    VALUES (pg_temp.id('loja'), 'income', 100, 50, pg_temp.id('dona'));
    RAISE EXCEPTION 'FALHOU: a API gravou pago_online_cents';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(NOT has_any_column_privilege('authenticated', 'public.finance_entries', 'UPDATE')
    AND NOT has_any_column_privilege('authenticated', 'public.comandas', 'INSERT, UPDATE'),
    'a API não atualiza o livro nem escreve em comandas');
  FOREACH v_sql IN ARRAY ARRAY[
    format('UPDATE public.comandas SET pago_online_cents = 1 WHERE id = %L', pg_temp.id('c:a1')),
    format('UPDATE public.finance_entries SET pago_online_cents = 5001 WHERE comanda_id = %L', pg_temp.id('c:a1'))
  ] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: aceitou %', v_sql;
    EXCEPTION WHEN check_violation OR object_not_in_prerequisite_state THEN NULL;
    END;
  END LOOP;
END $$;

-- 9) cancelar e falta
DO $$
DECLARE v_fim text; v_n text;
BEGIN
  FOREACH v_fim IN ARRAY ARRAY['canceled', 'no_show'] LOOP
    PERFORM pg_temp.agenda('g' || v_fim, CASE v_fim WHEN 'canceled' THEN '2026-10-17 15:00-03' ELSE '2026-10-17 16:00-03' END::timestamptz);
    PERFORM pg_temp.agenda('h' || v_fim, CASE v_fim WHEN 'canceled' THEN '2026-10-17 17:00-03' ELSE '2026-10-17 18:00-03' END::timestamptz);
    PERFORM pg_temp.abre('g' || v_fim);
    PERFORM pg_temp.abre('h' || v_fim);
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('c:h' || v_fim), pg_temp.id('loja'), 'product', 'Pomada', 3000, 1, 3000);
    FOREACH v_n IN ARRAY ARRAY['g', 'h'] LOOP
      EXECUTE format('UPDATE public.appointments SET status = %L WHERE id = %L', v_fim, pg_temp.id(v_n || v_fim));
    END LOOP;
    PERFORM pg_temp.igual((SELECT status || ':' || (closed_at IS NOT NULL) FROM public.comandas WHERE id = pg_temp.id('c:g' || v_fim)),
      'canceled:true', v_fim || ': a comanda só com o serviço sai junto');
    PERFORM pg_temp.igual((SELECT status FROM public.comandas WHERE id = pg_temp.id('c:h' || v_fim)),
      'open', v_fim || ': com produto continua aberta');
  END LOOP;
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('a2');
  PERFORM pg_temp.igual((SELECT status FROM public.comandas WHERE id = pg_temp.id('c:a2')), 'closed', 'a fechada não muda');
END $$;

-- 10) pagamentos por forma: uma comanda em duas partes conta uma vez no total
DO $$
DECLARE v_j jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v_j := public.brizu_financeiro_pagamentos(pg_temp.id('loja'), now() - interval '1 hour', now() + interval '1 hour');
  RESET ROLE;
  PERFORM pg_temp.igual((SELECT string_agg((l ->> 'metodo') || ':' || (l ->> 'quantidade') || ':' || (l ->> 'liquido_cents'), ',' ORDER BY l ->> 'metodo')
      FROM jsonb_array_elements(v_j -> 'linhas') AS l WHERE l ->> 'metodo' IS NOT NULL),
    'cash:2:5500,credit:1:3900,online:6:17100,pix:2:7500', 'cada parte na sua forma');
  PERFORM pg_temp.igual(v_j ->> 'comandas', '8', 'comandas fechadas');
END $$;

-- 11) "qualquer profissional", 22:30 em Brasília (já é o dia seguinte em UTC): Ana tem um atendimento
--     nesse dia; Bia, só no dia seguinte. Quem tem menos no dia é Bia
DO $$
DECLARE v_bia uuid; r record; v_dia date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Bia Prova') RETURNING id INTO v_bia;
  PERFORM pg_temp.agenda('z1', (v_dia + time '10:00') AT TIME ZONE 'America/Sao_Paulo');
  PERFORM pg_temp.agenda('z2', (v_dia + 1 + time '10:00') AT TIME ZONE 'America/Sao_Paulo');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET professional_id = v_bia WHERE id = pg_temp.id('z2');
  -- quem marca é a dona, para um cliente ligado à conta dela, numa loja aberta ao público
  UPDATE public.shops SET marketplace_visible = true, plan_status = 'active' WHERE id = pg_temp.id('loja');
  UPDATE public.clients SET auth_user_id = pg_temp.id('dona') WHERE id = pg_temp.id('cliente');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT pg_temp.id('loja'), d, '00:00', '23:59', false FROM generate_series(0, 6) AS d ON CONFLICT DO NOTHING;
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  SELECT * INTO r FROM public.book_appointment_any_professional(pg_temp.id('loja'), pg_temp.id('serv'), pg_temp.id('cliente'),
    (v_dia + time '22:30') AT TIME ZONE 'America/Sao_Paulo', (v_dia + time '23:00') AT TIME ZONE 'America/Sao_Paulo', 60);
  PERFORM pg_temp.confere(r.ok, 'marcou: ' || coalesce(r.error, '-'));
  PERFORM pg_temp.confere(r.professional_id = v_bia, 'escolheu quem tem menos no dia da loja');
END $$;

ROLLBACK;
