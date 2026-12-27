-- Contestação de pagamento (migração 20261124003310), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   aberta: o pagamento fica contestado, e o livro, a comanda e o retido não mudam (o repasse continua com a loja);
--   ganha: volta ao que era, contando o que já foi devolvido; perdida: segue contestado; perdida que vira ganha volta;
--   consulta do banco avisa e não muda o pagamento; nascer perdida é aceito; situação desconhecida conta como aberta;
--   repetida não duplica, e leitura velha não apaga a nova; duas contestações no mesmo pagamento;
--   aberta trava Estornar e "Ficar com o valor"; perdida libera só "Ficar com o valor";
--   a lista é da dona e da sócia, sem motivo do banco nem dado de cartão; a tabela ninguém lê pela API.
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
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-contestacao-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_rec, v_socia, v_ger, v_adm]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (v_dona, 'Prova Contestação', 'prova-contestacao-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}')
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
-- a lista como cada pessoa vê: cliente:valor:situação:pede provas
CREATE FUNCTION pg_temp.lista(_quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT coalesce(string_agg(cliente || ':' || valor_cents || ':' || situacao || ':' || pede_provas, ',' ORDER BY valor_cents), 'nada')
    INTO v FROM public.brizu_contestacoes_da_loja(pg_temp.id('loja'));
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.falhas() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT coalesce(string_agg(valor_cents || ':' || coalesce(contestacao, '-'), ','), 'nada')
    INTO v FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'));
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

-- 1) aberta e ganha, com o atendimento já concluído
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.agenda('a', '2026-10-10 15:00-03');
  v := pg_temp.paga('a', 2000);
  INSERT INTO ids VALUES ('p:a', v);
  PERFORM pg_temp.conclui('a');
  PERFORM pg_temp.igual(pg_temp.livro('a'), '5000:2000:-:false', 'a1: concluído com 20 online');
  PERFORM pg_temp.igual(pg_temp.banco('dp_a', v, 'needs_response'), 'aberta', 'a2: abre');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:0', 'a3: o pagamento fica contestado');
  PERFORM pg_temp.igual(pg_temp.livro('a'), '5000:2000:-:false', 'a4: em análise, o livro não muda');
  PERFORM pg_temp.igual(pg_temp.lista('dona'), 'Cliente Prova:2000:aberta:true', 'a5: a dona vê');
  PERFORM pg_temp.igual(pg_temp.banco('dp_a', v, 'needs_response'), 'aberta', 'a6: repetida');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.customer_payment_disputes WHERE payment_id = v), '1', 'a7: uma linha só');
  PERFORM pg_temp.igual(pg_temp.banco('dp_a', v, 'under_review'), 'aberta', 'a8: provas enviadas');
  PERFORM pg_temp.igual(pg_temp.lista('dona'), 'Cliente Prova:2000:aberta:false', 'a9: não pede mais provas');
  PERFORM pg_temp.igual(pg_temp.banco('dp_a', v, 'won'), 'ganha', 'a10: ganha');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'a11: volta a pago');
  -- quem leu a Stripe antes chega depois
  PERFORM pg_temp.igual(pg_temp.banco('dp_a', v, 'needs_response', 2000, -60), 'ganha', 'a12: leitura velha não apaga a nova');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'a13: e o pagamento segue pago');
  PERFORM pg_temp.igual(pg_temp.livro('a'), '5000:2000:-:false', 'a14: o livro não mudou em nenhum passo');
END $$;

-- o prazo que a dona lê: 3 dias antes do da Stripe; dentro deles, hoje; vencido, não pede mais nada
DO $$
DECLARE v_deu text; v_prazo interval; v_espera text;
BEGIN
  PERFORM pg_temp.agenda('z', '2026-10-09 15:00-03');
  PERFORM pg_temp.banco('dp_z', pg_temp.paga('z', 900), 'needs_response', 900);
  FOR v_prazo, v_espera IN VALUES (interval '10 days', 'true:7'), (interval '1 day', 'true:0'), (interval '-1 day', 'false:-1') LOOP
    UPDATE public.customer_payment_disputes SET prazo = now() + v_prazo WHERE stripe_dispute_id = 'dp_z';
    PERFORM pg_temp.como(pg_temp.id('dona'));
    SELECT pede_provas || ':' || round(extract(epoch FROM provas_ate - now()) / 86400) INTO v_deu
      FROM public.brizu_contestacoes_da_loja(pg_temp.id('loja')) WHERE valor_cents = 900;
    RESET ROLE;
    PERFORM pg_temp.igual(v_deu, v_espera, 'a15: prazo em ' || v_prazo);
  END LOOP;
  -- aberta não se apaga (20261124003311): encerra antes
  UPDATE public.customer_payment_disputes SET situacao = 'encerrada', encerrada_em = now() WHERE stripe_dispute_id = 'dp_z';
  DELETE FROM public.customer_payment_disputes WHERE stripe_dispute_id = 'dp_z';
END $$;

-- 2) quem vê, e o que a API não deixa
DO $$
DECLARE v_quem text; v_deu text;
BEGIN
  PERFORM pg_temp.igual(pg_temp.lista('socia'), 'Cliente Prova:2000:ganha:false', 'b1: a sócia vê o resultado');
  FOREACH v_quem IN ARRAY ARRAY['ana', 'recepcao', 'gerente', 'admin'] LOOP
    PERFORM pg_temp.igual(pg_temp.lista(v_quem), 'nada', 'b2: não vê: ' || v_quem);
  END LOOP;
  INSERT INTO ids VALUES ('estranha', gen_random_uuid());
  PERFORM pg_temp.igual(pg_temp.lista('estranha'), 'nada', 'b3: a dona de outra loja não vê');
  FOREACH v_quem IN ARRAY ARRAY[
    'SELECT 1 FROM public.customer_payment_disputes',
    'DELETE FROM public.customer_payment_disputes',
    $q$SELECT * FROM public.brizu_registrar_contestacao('dp_x', 'pi_x', NULL, 1, 'won', now(), now(), now())$q$,
    'SELECT * FROM public.brizu_contestacoes_a_conferir(1)'] LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      EXECUTE v_quem;
      v_deu := 'passou';
    EXCEPTION WHEN insufficient_privilege THEN v_deu := 'negado';
    END;
    RESET ROLE;
    PERFORM pg_temp.igual(v_deu, 'negado', 'b4: ' || v_quem);
  END LOOP;
END $$;

-- 3) as outras situações
DO $$
DECLARE v uuid; v_res uuid;
BEGIN
  PERFORM pg_temp.agenda('c', '2026-10-11 15:00-03');
  v := pg_temp.paga('c', 3000);
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'warning_needs_response', 3000), 'consulta', 'c1: consulta do banco');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'c2: a consulta não muda o pagamento');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'warning_closed', 3000), 'encerrada', 'c3: consulta encerrada');
  PERFORM pg_temp.igual(pg_temp.lista('dona'), 'Cliente Prova:2000:ganha:false', 'c4: a encerrada sai da lista');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'needs_response', 3000), 'aberta', 'c5: a consulta virou contestação');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:0', 'c6: agora fica contestado');
  -- uma segunda contestação no mesmo pagamento: ganhar uma não basta
  PERFORM pg_temp.igual(pg_temp.banco('dp_c2', v, 'lost', 1000), 'perdida', 'c7: a segunda já nasce perdida');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'won', 3000), 'ganha', 'c8: ganha a primeira');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:0', 'c9: a perdida segura o pagamento');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c2', v, 'won', 1000), 'ganha', 'c10: a perdida virou ganha');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'c11: volta a pago');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'situacao_nova', 3000), 'aberta', 'c12: situação que não conhecemos conta como aberta');
  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'won', 3000), 'ganha', 'c13: e se resolve depois');

  -- estorno parcial antes: ganhar volta ao estado certo, também quando a devolução confirma durante a contestação
  PERFORM pg_temp.agenda('d', '2026-10-12 15:00-03');
  v := pg_temp.paga('d', 2000, 'PARTIALLY_REFUNDED', 500);
  v_res := pg_temp.reserva(v, 1500, 'prova-contestacao-d');
  PERFORM pg_temp.banco('dp_d', v, 'needs_response', 1500);
  PERFORM pg_temp.stripe(v_res, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'CHARGEBACK:2000', 'd1: devolvido e ainda contestado');
  PERFORM pg_temp.banco('dp_d', v, 'won', 1500);
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'REFUNDED:2000', 'd2: ganha com tudo devolvido');
  v := pg_temp.paga('d', 2000, 'PARTIALLY_REFUNDED', 500);
  PERFORM pg_temp.banco('dp_d2', v, 'needs_response', 1500);
  PERFORM pg_temp.banco('dp_d2', v, 'won', 1500);
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PARTIALLY_REFUNDED:500', 'd3: ganha com parte devolvida');

  -- quem ainda não recebeu não tem o que contestar: o servidor tenta de novo depois
  v := pg_temp.paga('d', 700, 'PROCESSING');
  BEGIN
    PERFORM pg_temp.banco('dp_d3', v, 'needs_response', 700);
    RAISE EXCEPTION 'FALHOU: d4: contestou um pagamento sem confirmação';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'DISPUTE_PAYMENT_NOT_PAID' THEN RAISE; END IF;
  END;
  RESET ROLE;
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_registrar_contestacao('dp_z', 'pi_desconhecido', NULL, 1, 'won', now(), now(), now())),
    'd5: cobrança que não é do Brizu: nada');
  RESET ROLE;
END $$;

-- 4) o dinheiro continua com o estabelecimento enquanto o repasse não volta
DO $$
DECLARE v uuid;
BEGIN
  -- a comanda desconta o contestado: cobrar tudo de novo pesaria no cliente se o banco der razão ao estabelecimento
  PERFORM pg_temp.agenda('e', '2026-10-13 15:00-03');
  v := pg_temp.paga('e', 2000);
  PERFORM pg_temp.abre('e');
  PERFORM pg_temp.banco('dp_e', v, 'needs_response');
  PERFORM pg_temp.igual(pg_temp.fecha('e', 'cash', 0, 2000), 'true:5000:2000:0:-', 'e1: a comanda desconta');
  PERFORM pg_temp.igual(pg_temp.livro('e'), '5000:2000:cash:true', 'e2: 50 no livro, 20 online');
  PERFORM pg_temp.banco('dp_e', v, 'lost');
  PERFORM pg_temp.igual(pg_temp.livro('e'), '5000:2000:cash:true', 'e3: perdida sem repasse revertido: o livro não muda');
  -- falta durante a contestação: o sinal ficou com a loja
  PERFORM pg_temp.agenda('f', '2026-10-14 15:00-03');
  v := pg_temp.paga('f', 2000);
  PERFORM pg_temp.banco('dp_f', v, 'needs_response');
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  PERFORM public.brizu_mudar_status_atendimento(pg_temp.id('f'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('f'), '2000:2000:online:false', 'f1: o retido entra');
END $$;

-- 5) a devolução que falhou e a contestação
DO $$
DECLARE v uuid; v_res uuid; v_deu text;
BEGIN
  PERFORM pg_temp.agenda('g', '2026-10-15 15:00-03');
  v := pg_temp.paga('g', 2000);
  v_res := pg_temp.reserva(v, 2000, 'prova-contestacao-g');
  PERFORM pg_temp.conclui('g');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.falhas(), '2000:-', 'g1: falhou, e a dona pode decidir');
  PERFORM pg_temp.banco('dp_g', v, 'needs_response');
  PERFORM pg_temp.igual(pg_temp.falhas(), '2000:aberta', 'g2: continua no aviso, agora com a contestação');
  PERFORM pg_temp.igual(pg_temp.ficar(v_res), 'false', 'g3: ficar com o valor fica travado');
  BEGIN
    PERFORM pg_temp.reserva(v, 2000, 'prova-contestacao-g2');
    v_deu := 'passou';
  EXCEPTION WHEN raise_exception THEN v_deu := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.igual(v_deu, 'PAYMENT_NOT_REFUNDABLE', 'g4: estornar fica travado');
  PERFORM pg_temp.banco('dp_g', v, 'lost');
  PERFORM pg_temp.igual(pg_temp.falhas(), '2000:perdida', 'g5: perdida, o aviso segue');
  PERFORM pg_temp.igual(pg_temp.ficar(v_res), 'true', 'g6: e a dona registra que o valor ficou');
  PERFORM pg_temp.igual(pg_temp.livro('g'), '5000:2000:-:false', 'g7: o livro passa a dizer que 20 vieram online');
  PERFORM pg_temp.igual(pg_temp.falhas(), 'nada', 'g8: sai do aviso');
END $$;

-- 6) o rodízio da varredura: cada uma uma vez por hora; a encerrada, uma vez por dia
DO $$
DECLARE v_um text;
BEGIN
  UPDATE public.customer_payment_disputes SET conferir_em = clock_timestamp() + interval '1 day';
  UPDATE public.customer_payment_disputes SET conferir_em = clock_timestamp() - interval '1 minute' WHERE stripe_dispute_id = 'dp_f';
  SET LOCAL ROLE service_role;
  SELECT string_agg(x, ',') INTO v_um FROM public.brizu_contestacoes_a_conferir(10) AS x;
  PERFORM pg_temp.igual(v_um, 'dp_f', 'h1: só a que venceu');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_contestacoes_a_conferir(10)), 'h2: não repete na mesma hora');
  RESET ROLE;
  -- encerrada há mais de 120 dias: o banco não muda mais
  UPDATE public.customer_payment_disputes SET conferir_em = clock_timestamp() - interval '1 minute',
         encerrada_em = clock_timestamp() - interval '121 days' WHERE stripe_dispute_id = 'dp_e';
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_contestacoes_a_conferir(10)), 'h3: as antigas saem do rodízio');
  RESET ROLE;
  -- o resultado fica 7 dias à vista
  UPDATE public.customer_payment_disputes SET encerrada_em = clock_timestamp() - interval '8 days' WHERE encerrada_em IS NOT NULL;
  PERFORM pg_temp.igual(pg_temp.lista('dona'), 'Cliente Prova:2000:aberta:true', 'h4: só a aberta continua');
END $$;

ROLLBACK;
