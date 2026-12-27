-- Estorno feito fora do Brizu, no painel da Stripe (migração 20261124003311), pela API de verdade (roda como
-- supabase_admin; ver scripts/test-db-local.mjs). O livro da loja acompanha o repasse, não o que o cliente recebeu:
--   sem repasse revertido, o Brizu cobriu: o cliente recebeu, e a loja segue com o valor (livro, comanda e retido iguais);
--   com repasse revertido, sai do livro só essa parte, uma vez, por mais que o aviso se repita;
--   pendente não mexe em nada; estado velho não desfaz o novo;
--   falhou depois de criado na Stripe (docs.stripe.com/connect/destination-charges, "Failed refunds"): sem repasse revertido nada muda; com ele, o dinheiro está com o BRIZU, e o livro só volta
--   quando o repasse for refeito;
--   o que ainda dá para estornar desconta tudo o que o cliente já recebeu;
--   pagamento que chega depois da falta é valor retido; depois do cancelamento, quem devolve é a varredura.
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
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid(); v_rec uuid := gen_random_uuid(); v_socia uuid := gen_random_uuid(); v_ger uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_prof uuid; v_serv uuid; v_caixa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-painel-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_rec, v_socia, v_ger, v_adm]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (v_dona, 'Prova Painel', 'prova-painel-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_ana, 'professional'), (v_loja, v_rec, 'reception'), (v_loja, v_socia, 'owner'), (v_loja, v_ger, 'manager'), (v_loja, v_adm, 'admin') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000077') RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 60, 30) RETURNING id INTO v_serv;
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES (v_loja, v_dona, 1000, 'open')
  RETURNING id INTO v_caixa;
  INSERT INTO ids VALUES ('dona', v_dona), ('ana', v_ana), ('recepcao', v_rec), ('socia', v_socia), ('gerente', v_ger), ('admin', v_adm), ('loja', v_loja), ('cliente', v_cli),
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
CREATE FUNCTION pg_temp.igual(_veio text, _esperado text, _msg text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere(_veio IS NOT DISTINCT FROM _esperado, _msg || ': esperado ' || _esperado || ', veio ' || coalesce(_veio, 'nulo'))
$f$;

-- a devolução pelo caminho do servidor: reserva e estado da Stripe
CREATE FUNCTION pg_temp.reserva(_pag uuid, _valor integer, _chave text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT id INTO v FROM public.brizu_reservar_estorno(_pag, _valor, _chave, pg_temp.id('socia'), true);
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.stripe(_reserva uuid, _estado text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; v_pi text;
BEGIN
  SELECT p.provider_payment_id INTO v_pi FROM public.customer_payment_refunds r
    JOIN public.customer_payments p ON p.id = r.payment_id WHERE r.id = _reserva;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  v := public.brizu_aplicar_estorno(_reserva, CASE WHEN _estado <> 'nao_criado' THEN 're_' || replace(_reserva::text, '-', '') END,
    _estado, NULL, NULL, CASE WHEN _estado <> 'nao_criado' THEN v_pi END);
  RESET ROLE;
  RETURN v;
END $f$;

-- a contestação pelo caminho do servidor. _lida em segundos a partir de agora
CREATE FUNCTION pg_temp.banco(_dp text, _pag uuid, _estado text, _valor integer DEFAULT 2000, _lida integer DEFAULT 0)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v_pi text;
BEGIN
  SELECT provider_payment_id INTO v_pi FROM public.customer_payments WHERE id = _pag;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT * INTO r FROM public.brizu_registrar_contestacao(_dp, v_pi, NULL, _valor, _estado,
    now() + interval '10 days', now() - interval '1 day', clock_timestamp() + _lida * interval '1 second');
  RESET ROLE;
  RETURN r.situacao;
END $f$;
CREATE FUNCTION pg_temp.pagamento(_pag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT status || ':' || refunded_cents FROM public.customer_payments WHERE id = _pag
$f$;
CREATE FUNCTION pg_temp.falhas(_nome text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT coalesce(string_agg(valor_cents || ':' || coalesce(contestacao, '-'), ','), 'nada')
    INTO v FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja')) WHERE _nome IS NULL OR atendimento_id = pg_temp.id(_nome);
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.ficar(_estorno uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v := public.brizu_ficar_com_o_valor(_estorno);
  RESET ROLE;
  RETURN v::text;
END $f$;

-- o estorno do painel pelo caminho do servidor. Devolve a situação, 'ignorado' (não é do Brizu) ou o erro da regra
CREATE FUNCTION pg_temp.painel(_re text, _pi text, _valor integer, _estado text, _repasse integer DEFAULT 0)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  BEGIN
    SELECT * INTO r FROM public.brizu_registrar_estorno_do_painel(_re, _pi, _valor, _estado, _repasse, NULL);
    v := coalesce(r.situacao, 'ignorado');
  EXCEPTION WHEN raise_exception THEN v := SQLERRM;
  END;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.pi(_pag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT provider_payment_id FROM public.customer_payments WHERE id = _pag
$f$;
-- o que o livro diz que a loja ganhou com o atendimento: receitas menos as devoluções ligadas a elas
CREATE FUNCTION pg_temp.ganhou(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT (coalesce(sum(f.amount_cents), 0) - coalesce((SELECT sum(d.amount_cents) FROM public.finance_entries AS d
            WHERE d.devolve_receita_id IN (SELECT g.id FROM public.finance_entries AS g
                                            WHERE g.kind = 'income' AND g.appointment_id = pg_temp.id(_nome))), 0))::text
    FROM public.finance_entries AS f WHERE f.kind = 'income' AND f.appointment_id = pg_temp.id(_nome)
$f$;
CREATE FUNCTION pg_temp.estornos(_pag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT count(*)::text FROM public.customer_payment_refunds WHERE payment_id = _pag
$f$;
CREATE FUNCTION pg_temp.muda(_nome text, _para text) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.appointments SET status = _para::public.appointment_status WHERE id = pg_temp.id(_nome)
$f$;

-- 1) atendimento concluído: o livro segue o repasse
DO $$
DECLARE v uuid; v_pi text;
BEGIN
  PERFORM pg_temp.agenda('a', '2026-10-10 15:00-03');
  v := pg_temp.paga('a', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('a');
  PERFORM pg_temp.igual(pg_temp.painel('re_a', v_pi, 2000, 'succeeded', 0), 'SUCCEEDED', 'a1: o Brizu cobriu');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'REFUNDED:2000', 'a2: o cliente recebeu tudo');
  PERFORM pg_temp.igual(pg_temp.ganhou('a'), '5000', 'a3: a loja segue com o valor');

  PERFORM pg_temp.agenda('b', '2026-10-11 15:00-03');
  v := pg_temp.paga('b', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('b');
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.igual(pg_temp.painel('re_b', v_pi, 2000, 'succeeded', 2000), 'SUCCEEDED', 'a4: aviso ' || i);
  END LOOP;
  PERFORM pg_temp.igual(pg_temp.estornos(v), '1', 'a5: três avisos, um estorno');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'REFUNDED:2000', 'a6: contado uma vez');
  PERFORM pg_temp.igual(pg_temp.ganhou('b'), '3000', 'a7: saiu o repasse, uma vez');

  -- parcial, com só parte do repasse revertida: cada conta usa a sua parte
  PERFORM pg_temp.agenda('c', '2026-10-12 15:00-03');
  v := pg_temp.paga('c', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('c');
  PERFORM pg_temp.igual(pg_temp.painel('re_c', v_pi, 1000, 'succeeded', 400), 'SUCCEEDED', 'a8: parcial');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PARTIALLY_REFUNDED:1000', 'a9: o cliente recebeu 10');
  PERFORM pg_temp.igual(pg_temp.ganhou('c'), '4600', 'a10: a loja perdeu 4');
  BEGIN
    PERFORM pg_temp.reserva(v, 1001, 'prova:c:demais');
    PERFORM pg_temp.confere(false, 'a11: passou do que o cliente ainda não recebeu');
  EXCEPTION WHEN raise_exception THEN
    RESET ROLE;
    PERFORM pg_temp.igual(SQLERRM, 'INVALID_REFUND_AMOUNT', 'a11');
  END;
  PERFORM pg_temp.igual(pg_temp.stripe(pg_temp.reserva(v, 1000, 'prova:c:resto'), 'succeeded'), 'SUCCEEDED', 'a12: o resto, pelo app');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'REFUNDED:2000', 'a13: tudo devolvido');
  PERFORM pg_temp.igual(pg_temp.ganhou('c'), '3600', 'a14: 4 do painel e 10 do app; os 6 cobertos ficam');
END $$;

-- 2) pendente, fora de ordem e falha depois de confirmado
DO $$
DECLARE v uuid; v_pi text;
BEGIN
  PERFORM pg_temp.agenda('d', '2026-10-13 15:00-03');
  v := pg_temp.paga('d', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('d');
  PERFORM pg_temp.igual(pg_temp.painel('re_d', v_pi, 2000, 'pending', 0), 'PENDING', 'b1: pendente');
  PERFORM pg_temp.igual(pg_temp.pagamento(v) || ':' || pg_temp.ganhou('d'), 'PAID:0:5000', 'b2: nada muda ainda');
  PERFORM pg_temp.igual(pg_temp.painel('re_d', v_pi, 2000, 'succeeded', 0), 'SUCCEEDED', 'b3: confirmou');
  PERFORM pg_temp.igual(pg_temp.painel('re_d', v_pi, 2000, 'pending', 0), 'SUCCEEDED', 'b4: aviso velho não desfaz');
  PERFORM pg_temp.igual(pg_temp.painel('re_d', v_pi, 2000, 'failed', 0), 'FAILED', 'b5: o banco recusou depois');
  PERFORM pg_temp.igual(pg_temp.pagamento(v) || ':' || pg_temp.ganhou('d'), 'PAID:0:5000', 'b6: o cliente não recebeu, a loja nunca perdeu');
  PERFORM pg_temp.igual(pg_temp.painel('re_d', v_pi, 2000, 'succeeded', 0), 'FAILED', 'b7: confirmação velha não ressuscita');

  -- com o repasse revertido, a Stripe devolve o valor à PLATAFORMA: a loja continua sem ele
  PERFORM pg_temp.agenda('e', '2026-10-14 15:00-03');
  v := pg_temp.paga('e', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('e');
  PERFORM pg_temp.painel('re_e', v_pi, 2000, 'succeeded', 2000);
  PERFORM pg_temp.igual(pg_temp.painel('re_e', v_pi, 2000, 'failed', 2000), 'FAILED', 'b8: falhou');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'b9: o cliente não recebeu');
  PERFORM pg_temp.igual(pg_temp.ganhou('e'), '3000', 'b10: o repasse não foi refeito, o livro não volta');
  -- a falha avisada duas vezes: um repasse só a refazer
  PERFORM pg_temp.painel('re_e', v_pi, 2000, 'failed', 2000);
  PERFORM pg_temp.igual(private.brizu_repasse_a_refazer(v)::text || ':' || pg_temp.ganhou('e'), '2000:3000', 'b17: repetida, um repasse só');
  -- a falha é do Brizu resolver: a dona não pode "ficar" com um valor que não está com ela
  PERFORM pg_temp.igual(pg_temp.falhas(), 'nada', 'b11: não pede decisão à dona');
  PERFORM pg_temp.igual(pg_temp.ficar((SELECT id FROM public.customer_payment_refunds WHERE stripe_refund_id = 're_e')),
    'false', 'b12: nem pela API');

  -- o mesmo vale para o estorno pedido pelo app, que sempre reverte o repasse
  PERFORM pg_temp.agenda('f', '2026-10-15 15:00-03');
  v := pg_temp.paga('f', 2000);
  PERFORM pg_temp.conclui('f');
  INSERT INTO ids VALUES ('r:f', pg_temp.reserva(v, 2000, 'prova:f'));
  PERFORM pg_temp.stripe(pg_temp.id('r:f'), 'succeeded');
  PERFORM pg_temp.igual(pg_temp.stripe(pg_temp.id('r:f'), 'failed'), 'FAILED', 'b13: pelo app, falhou depois');
  PERFORM pg_temp.igual(pg_temp.pagamento(v) || ':' || pg_temp.ganhou('f'), 'PAID:0:3000', 'b14: mesma conta');
  PERFORM pg_temp.stripe(pg_temp.id('r:f'), 'failed');
  PERFORM pg_temp.igual(private.brizu_repasse_a_refazer(v)::text || ':' || pg_temp.ganhou('f'), '2000:3000', 'b18: pelo app, repetida');
  -- a Stripe reverte o repasse ao criar o estorno: pendente que falha também deixa o dinheiro com a plataforma
  PERFORM pg_temp.agenda('w', '2026-11-02 15:00-03');
  v := pg_temp.paga('w', 2000);
  PERFORM pg_temp.conclui('w');
  INSERT INTO ids VALUES ('r:w', pg_temp.reserva(v, 2000, 'prova:w'));
  PERFORM pg_temp.stripe(pg_temp.id('r:w'), 'pending');
  PERFORM pg_temp.stripe(pg_temp.id('r:w'), 'failed');
  PERFORM pg_temp.igual(pg_temp.ganhou('w'), '3000', 'b16: pendente que falhou');
  -- recusado antes de sair: o repasse nunca foi revertido
  PERFORM pg_temp.agenda('g', '2026-10-16 15:00-03');
  v := pg_temp.paga('g', 2000);
  PERFORM pg_temp.conclui('g');
  PERFORM pg_temp.stripe(pg_temp.reserva(v, 2000, 'prova:g'), 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.ganhou('g'), '5000', 'b15: nunca saiu, nada mudou');
END $$;

-- 3) antes de concluir: comanda, conclusão e retido usam o que ficou com a loja
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.agenda('h', '2026-10-17 15:00-03');
  v := pg_temp.paga('h', 2000);
  PERFORM pg_temp.painel('re_h', pg_temp.pi(v), 2000, 'succeeded', 0);
  PERFORM pg_temp.conclui('h');
  PERFORM pg_temp.igual(pg_temp.livro('h'), '5000:2000:-:false', 'c1: coberto, os 20 seguem como pagos online');
  PERFORM pg_temp.agenda('i', '2026-10-18 15:00-03');
  v := pg_temp.paga('i', 2000);
  PERFORM pg_temp.painel('re_i', pg_temp.pi(v), 2000, 'succeeded', 2000);
  PERFORM pg_temp.conclui('i');
  PERFORM pg_temp.igual(pg_temp.livro('i'), '5000:0:-:false', 'c2: revertido, nada foi pago online');

  PERFORM pg_temp.agenda('j', '2026-10-19 15:00-03');
  v := pg_temp.paga('j', 2000);
  PERFORM pg_temp.painel('re_j', pg_temp.pi(v), 2000, 'succeeded', 500);
  PERFORM pg_temp.abre('j');
  PERFORM pg_temp.igual(pg_temp.fecha('j', 'cash', 0, 1500), 'true:5000:1500:0:-', 'c3: desconta só os 15 que ficaram');

  PERFORM pg_temp.agenda('k', '2026-10-20 15:00-03');
  v := pg_temp.paga('k', 2000);
  PERFORM pg_temp.painel('re_k', pg_temp.pi(v), 2000, 'succeeded', 500);
  PERFORM pg_temp.muda('k', 'canceled');
  PERFORM pg_temp.igual(pg_temp.ganhou('k'), '1500', 'c5: cancelado, retém o que ficou');
  -- já retido, e só depois o painel estorna
  PERFORM pg_temp.agenda('l', '2026-10-21 15:00-03');
  v := pg_temp.paga('l', 2000);
  PERFORM pg_temp.muda('l', 'canceled');
  PERFORM pg_temp.painel('re_l', pg_temp.pi(v), 2000, 'succeeded', 2000);
  PERFORM pg_temp.igual(pg_temp.ganhou('l'), '0', 'c6: o retido voltou ao cliente');
  -- pendente do painel não segura mais do que o repasse
  PERFORM pg_temp.agenda('m', '2026-10-22 15:00-03');
  v := pg_temp.paga('m', 2000);
  PERFORM pg_temp.painel('re_m', pg_temp.pi(v), 2000, 'pending', 0);
  PERFORM pg_temp.conclui('m');
  PERFORM pg_temp.igual(pg_temp.livro('m'), '5000:2000:-:false', 'c7: pendente e coberto');
END $$;

-- 4) junto com contestação e com um estorno pedido pelo app
DO $$
DECLARE v uuid; v_app uuid;
BEGIN
  PERFORM pg_temp.agenda('n', '2026-10-23 15:00-03');
  v := pg_temp.paga('n', 2000);
  PERFORM pg_temp.conclui('n');
  PERFORM pg_temp.painel('re_n', pg_temp.pi(v), 500, 'succeeded', 0);
  PERFORM pg_temp.banco('dp_n', v, 'needs_response', 1500);
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:500', 'd1: contestado, com o estorno contado');
  -- o aviso do estorno chega de novo com a contestação aberta: não tira o contestado
  PERFORM pg_temp.painel('re_n', pg_temp.pi(v), 500, 'succeeded', 0);
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:500', 'd2: segue contestado');
  PERFORM pg_temp.banco('dp_n', v, 'won', 1500, 1);
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PARTIALLY_REFUNDED:500', 'd3: ganhou, volta com o estorno');
  PERFORM pg_temp.igual(pg_temp.ganhou('n'), '5000', 'd4: o livro não mudou em nenhum passo');

  -- pedido no app ainda sem resposta, e alguém estorna no painel: o que aconteceu conta, o pedido não vira dinheiro
  PERFORM pg_temp.agenda('o', '2026-10-24 15:00-03');
  v := pg_temp.paga('o', 2000);
  PERFORM pg_temp.conclui('o');
  v_app := pg_temp.reserva(v, 2000, 'prova:o');
  PERFORM pg_temp.igual(pg_temp.painel('re_o', pg_temp.pi(v), 2000, 'succeeded', 2000), 'SUCCEEDED', 'd5: o painel saiu');
  PERFORM pg_temp.stripe(v_app, 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.pagamento(v) || ':' || pg_temp.ganhou('o'), 'REFUNDED:2000:3000', 'd6: uma devolução só');

  -- o mesmo estorno, que era do app e perdeu a marca: não vira outro
  PERFORM pg_temp.agenda('p', '2026-10-25 15:00-03');
  v := pg_temp.paga('p', 2000);
  PERFORM pg_temp.conclui('p');
  v_app := pg_temp.reserva(v, 2000, 'prova:p');
  PERFORM pg_temp.stripe(v_app, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.painel('re_' || replace(v_app::text, '-', ''), pg_temp.pi(v), 2000, 'succeeded', 0), 'SUCCEEDED', 'd7: já conhecido');
  PERFORM pg_temp.igual(pg_temp.estornos(v) || ':' || pg_temp.ganhou('p'), '1:3000', 'd8: não duplica nem troca o repasse');
END $$;

-- 5) o que é recusado, e quem pode chamar
DO $$
DECLARE v uuid; v_pi text; v_outro uuid; v_sql text; v_deu text;
BEGIN
  PERFORM pg_temp.agenda('q', '2026-10-26 15:00-03');
  v := pg_temp.paga('q', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('q');
  PERFORM pg_temp.igual(pg_temp.painel('re_q0', 'pi_de_assinatura', 2000, 'succeeded', 0), 'ignorado', 'e1: não é do Brizu');
  PERFORM pg_temp.igual(pg_temp.painel('re_q1', v_pi, 2001, 'succeeded', 0), 'REFUND_OVER_BALANCE', 'e2: mais do que foi pago');
  PERFORM pg_temp.igual(pg_temp.painel('re_q2', v_pi, 1000, 'succeeded', 1001), 'REFUND_TRANSFER_MISMATCH', 'e3: repasse maior que o estorno');
  PERFORM pg_temp.igual(pg_temp.painel('re_q3', v_pi, 1000, 'succeeded', -1), 'REFUND_TRANSFER_MISMATCH', 'e4: repasse negativo');
  PERFORM pg_temp.igual(pg_temp.painel('re_q4', v_pi, 1000, 'succeeded', NULL), 'REFUND_TRANSFER_MISMATCH', 'e5: sem saber do repasse, não grava');
  PERFORM pg_temp.igual(pg_temp.estornos(v) || ':' || pg_temp.pagamento(v) || ':' || pg_temp.ganhou('q'), '0:PAID:0:5000', 'e6: nada ficou para trás');
  -- o mesmo estorno, dito com outro valor ou de outro pagamento
  PERFORM pg_temp.painel('re_q', v_pi, 500, 'succeeded', 0);
  PERFORM pg_temp.igual(pg_temp.painel('re_q', v_pi, 600, 'succeeded', 0), 'REFUND_AMOUNT_MISMATCH', 'e7: outro valor');
  PERFORM pg_temp.agenda('r', '2026-10-27 15:00-03');
  v_outro := pg_temp.paga('r', 2000);
  PERFORM pg_temp.igual(pg_temp.painel('re_q', pg_temp.pi(v_outro), 500, 'succeeded', 0), 'REFUND_PAYMENT_INTENT_MISMATCH', 'e8: outro pagamento');
  -- a confirmação do pagamento ainda não chegou: quem chama tenta de novo
  PERFORM pg_temp.agenda('s', '2026-10-28 15:00-03');
  v_outro := pg_temp.paga('s', 2000, 'PROCESSING');
  PERFORM pg_temp.igual(pg_temp.painel('re_s', pg_temp.pi(v_outro), 500, 'succeeded', 0), 'REFUND_PAYMENT_NOT_PAID', 'e9: ainda não pago aqui');

  FOREACH v_sql IN ARRAY ARRAY[
    $q$SELECT * FROM public.brizu_registrar_estorno_do_painel('re_x', 'pi_x', 1, 'succeeded', 0, NULL)$q$,
    $q$SELECT public.brizu_reter_pagamento_tardio(gen_random_uuid())$q$,
    'UPDATE public.customer_payment_refunds SET repasse_cents = 0'] LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      EXECUTE v_sql;
      v_deu := 'passou';
    EXCEPTION WHEN insufficient_privilege THEN v_deu := 'negado';
    END;
    RESET ROLE;
    PERFORM pg_temp.igual(v_deu, 'negado', 'e10: ' || v_sql);
  END LOOP;
END $$;

-- 6) pagamento que chega depois da falta
CREATE FUNCTION pg_temp.tardio(_nome text) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  v := public.brizu_reter_pagamento_tardio(pg_temp.id(_nome));
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.a_reter(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT count(*)::text FROM public.brizu_cobranca_pendencias(200) AS x
   WHERE x.tipo = 'reter' AND x.agendamento_id = pg_temp.id(_nome)
$f$;
DO $$
BEGIN
  PERFORM pg_temp.agenda('t', '2026-10-29 15:00-03');
  PERFORM pg_temp.muda('t', 'no_show');
  PERFORM pg_temp.igual(pg_temp.a_reter('t'), '0', 'f1: falta sem pagamento, nada a fazer');
  PERFORM pg_temp.paga('t', 2000);
  PERFORM pg_temp.igual(pg_temp.a_reter('t'), '1', 'f2: pagou depois da falta, a varredura acha');
  PERFORM pg_temp.tardio('t');
  PERFORM pg_temp.tardio('t');
  PERFORM pg_temp.igual(pg_temp.ganhou('t'), '2000', 'f3: valor retido, uma vez');
  PERFORM pg_temp.igual(pg_temp.a_reter('t'), '0', 'f4: sai da fila');
  -- um segundo pagamento da mesma falta: o retido que já existe cresce
  PERFORM pg_temp.paga('t', 700);
  PERFORM pg_temp.igual(pg_temp.a_reter('t'), '1', 'f7: outro pagamento, a varredura acha de novo');
  PERFORM pg_temp.tardio('t');
  PERFORM pg_temp.igual(pg_temp.ganhou('t') || ':' || pg_temp.a_reter('t'), '2700:0', 'f8: retido acompanha');
  -- a pessoa desfez a falta entre a varredura ler e agir
  PERFORM pg_temp.agenda('u', '2026-10-30 15:00-03');
  PERFORM pg_temp.muda('u', 'no_show');
  PERFORM pg_temp.paga('u', 2000);
  PERFORM pg_temp.muda('u', 'confirmed');
  PERFORM pg_temp.igual(pg_temp.tardio('u')::text, 'false', 'f10: a falta já foi desfeita, nada foi feito');
  PERFORM pg_temp.igual(pg_temp.ganhou('u'), '0', 'f5: voltou a ser sinal');
  -- cancelado e pago depois: quem age é o estorno automático
  PERFORM pg_temp.agenda('v', '2026-10-31 15:00-03');
  PERFORM pg_temp.muda('v', 'canceled');
  PERFORM pg_temp.paga('v', 2000);
  PERFORM pg_temp.igual(pg_temp.a_reter('v'), '0', 'f6: cancelado não entra nesta fila');
  -- a receita da falta já é outra (cobrada no balcão): não há retido a corrigir, e a fila não repete isto para sempre
  PERFORM pg_temp.agenda('x9', '2026-11-03 15:00-03');
  PERFORM pg_temp.muda('x9', 'no_show');
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, description, entry_date, appointment_id)
    VALUES (pg_temp.id('loja'), 'income', 3000, 'cash', 'Falta cobrada', current_date, pg_temp.id('x9'));
  PERFORM pg_temp.paga('x9', 2000);
  PERFORM pg_temp.igual(pg_temp.a_reter('x9'), '0', 'f9: outra receita, nada a reter');
END $$;

-- 7) o que a leitura do código mostrou que faltava provar
DO $$
DECLARE v uuid; v_pi text; v_app uuid; v_deu text; r jsonb;
BEGIN
  -- a chamada demorou, a reserva fechou como não criada, e o estorno aparece na Stripe já falhado: o repasse saiu
  PERFORM pg_temp.agenda('g1', '2026-11-03 15:00-03');
  v := pg_temp.paga('g1', 2000);
  PERFORM pg_temp.conclui('g1');
  v_app := pg_temp.reserva(v, 2000, 'prova:g1');
  PERFORM pg_temp.stripe(v_app, 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.falhas('g1'), '2000:-', 'g1: não saiu, a dona decide');
  PERFORM pg_temp.stripe(v_app, 'failed');
  PERFORM pg_temp.igual(private.brizu_repasse_a_refazer(v)::text || ':' || pg_temp.ganhou('g1') || ':' || pg_temp.falhas('g1'),
    '2000:3000:nada', 'g2: saiu e falhou, é do Brizu resolver');
  PERFORM pg_temp.igual((SELECT description FROM public.finance_entries WHERE external_ref = 'estorno:' || v_app),
    'Repasse a refazer: a devolução falhou, e o valor está com o Brizu', 'g3: o livro diz onde o valor está');

  -- até refazer o repasse, estornar espera
  BEGIN
    PERFORM pg_temp.reserva(v, 2000, 'prova:g1:de-novo');
    v_deu := 'passou';
  EXCEPTION WHEN raise_exception THEN v_deu := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.igual(v_deu, 'REFUND_TRANSFER_PENDING', 'g4: estornar espera');
  PERFORM pg_temp.agenda('g5', now() + interval '3 days');
  v := pg_temp.paga('g5', 2000);
  PERFORM pg_temp.stripe(pg_temp.reserva(v, 2000, 'prova:g5'), 'failed');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_cancelar_e_devolver(pg_temp.id('g5'), v, 2000);
  RESET ROLE;
  PERFORM pg_temp.igual((r ->> 'code') || ':' || (SELECT status FROM public.appointments WHERE id = pg_temp.id('g5')),
    'REPASSE_A_REFAZER:confirmed', 'g5: cancelar e devolver recusa sem cancelar');

  -- a reversão aparece com o estorno ainda pendente; depois de confirmado, é divergência
  PERFORM pg_temp.agenda('g6', '2026-11-05 15:00-03');
  v := pg_temp.paga('g6', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('g6');
  PERFORM pg_temp.painel('re_g6', v_pi, 2000, 'pending', 0);
  PERFORM pg_temp.igual(pg_temp.painel('re_g6', v_pi, 2000, 'succeeded', 1500), 'SUCCEEDED', 'g6: confirmou com reversão');
  PERFORM pg_temp.igual(pg_temp.ganhou('g6'), '3500', 'g7: saiu o que foi revertido');
  PERFORM pg_temp.igual(pg_temp.painel('re_g6', v_pi, 2000, 'succeeded', 2000), 'REFUND_TRANSFER_MISMATCH', 'g8: mudou depois de confirmado');
  PERFORM pg_temp.igual(pg_temp.painel('re_g6', v_pi, 2000, 'succeeded', 0) || ':' || pg_temp.ganhou('g6'), 'SUCCEEDED:3500', 'g9: leitura menor não devolve ao livro');

  -- dois estornos parciais do painel, um coberto e outro revertido, e um terceiro que não cabe
  PERFORM pg_temp.agenda('g10', '2026-11-06 15:00-03');
  v := pg_temp.paga('g10', 2000); v_pi := pg_temp.pi(v);
  PERFORM pg_temp.conclui('g10');
  PERFORM pg_temp.painel('re_g10a', v_pi, 700, 'succeeded', 0);
  PERFORM pg_temp.painel('re_g10b', v_pi, 800, 'succeeded', 800);
  PERFORM pg_temp.igual(pg_temp.painel('re_g10c', v_pi, 501, 'succeeded', 0), 'REFUND_OVER_BALANCE', 'g10: passou do pago');
  PERFORM pg_temp.igual(pg_temp.pagamento(v) || ':' || pg_temp.ganhou('g10') || ':' || pg_temp.estornos(v),
    'PARTIALLY_REFUNDED:1500:4200:2', 'g11: cada um na sua conta');
END $$;

-- 8) a guarda da contestação e o que o titular recebe
DO $$
DECLARE v uuid; v_deu text; v_linhas jsonb;
BEGIN
  PERFORM pg_temp.agenda('h1', '2026-11-07 15:00-03');
  v := pg_temp.paga('h1', 2000);
  PERFORM pg_temp.banco('dp_h1', v, 'needs_response');
  BEGIN
    DELETE FROM public.customer_payment_disputes WHERE stripe_dispute_id = 'dp_h1';
    v_deu := 'apagou';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN v_deu := 'recusado';
  END;
  PERFORM pg_temp.igual(v_deu, 'recusado', 'h1: aberta não se apaga');
  UPDATE public.appointments SET agendado_por = pg_temp.id('ana') WHERE id = pg_temp.id('h1');
  v_linhas := private.brizu_exportar_contestacoes(pg_temp.id('ana'), '{}') -> 'contestacoes';
  PERFORM pg_temp.igual(jsonb_array_length(v_linhas) || ':' || (v_linhas -> 0 ->> 'situacao') || ':' || (v_linhas -> 0 ->> 'valor_centavos'),
    '1:aberta:2000', 'h2: quem agendou recebe a dele');
  PERFORM pg_temp.confere(v_linhas::text !~ '(dp_|pi_|needs_response)', 'h3: sem dado do banco nem código da Stripe');
  v_linhas := private.brizu_exportar_contestacoes(pg_temp.id('gerente'), '{}') -> 'contestacoes';
  PERFORM pg_temp.igual(v_linhas::text, '[]', 'h4: outra pessoa não recebe nada');
  -- sem conta no agendamento, vale a ficha; ligada só pelo telefone, só o que veio depois da ligação
  UPDATE public.appointments SET agendado_por = NULL WHERE id = pg_temp.id('h1');
  UPDATE public.customer_payments SET client_id = pg_temp.id('cliente') WHERE id = v;
  DELETE FROM private.brizu_ficha_ligada WHERE client_id = pg_temp.id('cliente');
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, so_telefone, ligada_em)
    VALUES (pg_temp.id('cliente'), pg_temp.id('gerente'), true, now() + interval '1 day');
  v_linhas := private.brizu_exportar_contestacoes(pg_temp.id('gerente'), ARRAY[pg_temp.id('cliente')]) -> 'contestacoes';
  PERFORM pg_temp.igual(v_linhas::text, '[]', 'h6: anterior à ligação da ficha não sai');
  UPDATE private.brizu_ficha_ligada SET ligada_em = now() - interval '1 day' WHERE client_id = pg_temp.id('cliente');
  v_linhas := private.brizu_exportar_contestacoes(pg_temp.id('gerente'), ARRAY[pg_temp.id('cliente')]) -> 'contestacoes';
  PERFORM pg_temp.confere(v_linhas @> '[{"situacao": "aberta", "valor_centavos": 2000}]', 'h7: posterior à ligação sai');
  PERFORM pg_temp.banco('dp_h1', v, 'lost', 2000, 1);
  DELETE FROM public.customer_payment_disputes WHERE stripe_dispute_id = 'dp_h1';
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.customer_payment_disputes WHERE stripe_dispute_id = 'dp_h1'), '0', 'h5: encerrada sai com o pagamento');
END $$;

ROLLBACK;
