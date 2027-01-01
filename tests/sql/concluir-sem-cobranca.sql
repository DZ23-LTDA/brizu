-- Concluir sem cobrança a comanda coberta pelo clube ou pelo pacote (migração 20261124003560), no banco EM VIGOR, pelas rotinas de verdade.
--   1) sem item, fecha com zero e a forma 'clube': nenhuma receita, nada na gaveta, e a gorjeta em Pix entra;
--   2) ATAQUES: comanda vazia sem clube, com forma, com formas, com cupom ou com desconto não fecha; nem a de outro
--      estabelecimento; profissional, cliente e estranho não fecham nem leem;
--   3) com o item de um acompanhante, cobra o item: sem forma não fecha, e a receita é só a dele;
--   4) o quadro de formas e a contagem do ticket médio não levam a comanda do clube;
--   5) dinheiro com o caixa fechado fica marcado na comanda; com ele aberto, ou em Pix, não;
--   6) desfeito o atendimento depois, a conclusão volta a contar o uso, sem receita;
--   7) pacote: a sessão é baixada uma vez só, na reserva; cancelar o atendimento depois a devolve, como sempre.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, coalesce(_veio, 'nulo'), coalesce(_certo, 'nulo');
  END IF;
END $f$;
-- uma consulta de um valor só, em nome de alguém, pela API; o erro volta como SQLSTATE
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE;
  END;
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.marca(_nome text, _servico text, _pacote text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid; v_inicio timestamptz := now() + (SELECT count(*) FROM ids) * interval '1 minute';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('bruna'), pg_temp.id(_servico), v_inicio, v_inicio + interval '1 minute', 'confirmed', 50)
  RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v);
  IF _pacote IS NOT NULL THEN
    UPDATE public.appointments SET price = 0 WHERE id = v;
    UPDATE public.client_packages SET sessions_used = sessions_used + 1 WHERE id = pg_temp.id(_pacote);
    INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
    VALUES (v, pg_temp.id('loja'), 'pacote', 'confirmed', 'confirmed', 'equipe', jsonb_build_object('client_package_id', pg_temp.id(_pacote)));
  END IF;
  SELECT r.comanda_id INTO v FROM (SELECT pg_temp.tenta('recepcao', format(
    'SELECT x.comanda_id FROM public.brizu_abrir_comanda_do_atendimento(%L, %L) AS x', pg_temp.id('loja'), v))::uuid AS comanda_id) AS r;
  INSERT INTO ids VALUES ('c:' || _nome, v);
END $f$;
CREATE FUNCTION pg_temp.fecha(_quem text, _nome text, _forma text DEFAULT NULL, _desconto integer DEFAULT 0, _cupom text DEFAULT NULL,
                              _formas jsonb DEFAULT NULL, _gorjetas jsonb DEFAULT NULL, _loja text DEFAULT 'loja') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format(
    'SELECT coalesce(r.reason, r.total_cents || '' '' || r.cash_linked) FROM public.dz23_close_comanda(%L, %L, %L, %L, %L, NULL, NULL, %L, %L) AS r',
    pg_temp.id(_loja), pg_temp.id('c:' || _nome), _forma, _desconto, _cupom, _formas, _gorjetas))
$f$;
CREATE FUNCTION pg_temp.le(_quem text, _nome text, _campo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT public.brizu_devolucoes_da_comanda(%L) ->> %L', pg_temp.id('c:' || _nome), _campo))
$f$;
CREATE FUNCTION pg_temp.comanda(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', c.status, c.payment_method, c.total_cents, 'receitas',
                   (SELECT count(*) FROM public.finance_entries f WHERE f.comanda_id = c.id OR f.appointment_id = c.appointment_id))
    FROM public.comandas c WHERE c.id = pg_temp.id('c:' || _nome)
$f$;
CREATE FUNCTION pg_temp.quadro() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta('dona', format($q$SELECT (r ->> 'comandas') || ' ' || coalesce((SELECT string_agg(concat_ws(' ', l ->> 'metodo', l ->> 'quantidade', l ->> 'liquido_cents'), ', '
             ORDER BY l ->> 'metodo') FROM jsonb_array_elements(r -> 'linhas') AS l), 'nada')
      FROM public.brizu_financeiro_pagamentos(%L, now() - interval '1 day', now() + interval '1 day') AS r$q$, pg_temp.id('loja')))
$f$;

DO $monta$
DECLARE n text; v uuid; v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'recepcao', 'ana_conta', 'bruna_conta', 'estranho', 'dona_b', 'pedido'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-comanda-clube-' || i.id || '@teste.invalid' FROM ids i WHERE i.nome <> 'pedido';
  FOREACH n IN ARRAY ARRAY['dona', 'dona_b'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
    VALUES (ARRAY['barbearia'], pg_temp.id(n), 'Prova comanda do clube', 'prova-comanda-clube-' || replace(pg_temp.id(n)::text, '-', ''),
            'active', now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE n WHEN 'dona' THEN 'loja' ELSE 'loja_b' END, v);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v, pg_temp.id(n), 'owner') ON CONFLICT DO NOTHING;
  END LOOP;
  v_loja := pg_temp.id('loja');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana_conta'), 'professional');
  INSERT INTO public.professionals (shop_id, name, active, user_id) VALUES (v_loja, 'Ana', true, pg_temp.id('ana_conta')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  FOREACH n IN ARRAY ARRAY['Corte', 'Barba'] LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, n, 50, 30, true) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone, user_id, auth_user_id)
  VALUES (v_loja, 'Bruna', '11955550001', pg_temp.id('bruna_conta'), pg_temp.id('bruna_conta')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('bruna', v);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active, benefits)
  VALUES (v_loja, 'Clube prova', 9000, 'monthly', true, jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 9)))
  RETURNING id INTO v;
  INSERT INTO ids VALUES ('plano', v);
END $monta$;
SELECT pg_temp.igual('monta: entra no clube', pg_temp.tenta('recepcao', format('SELECT public.brizu_incluir_no_clube(%L, %L, %L, ''pix'', %L) ->> ''ok''',
  pg_temp.id('loja'), pg_temp.id('bruna'), pg_temp.id('plano'), pg_temp.id('pedido'))), 'true');

-- 1)
SELECT pg_temp.marca('um', 'Corte');
SELECT pg_temp.igual('1) a tela sabe que pode concluir', pg_temp.le('recepcao', 'um', 'coberta_por'), 'clube');
SELECT pg_temp.igual('1) conclui, com gorjeta em Pix', pg_temp.fecha('recepcao', 'um', _gorjetas =>
  jsonb_build_array(jsonb_build_object('profissional', pg_temp.id('ana'), 'forma', 'pix', 'valor_cents', 700))), '0 false');
SELECT pg_temp.igual('1) fechada pelo clube, sem receita', pg_temp.comanda('um'), 'closed clube 0 receitas 0');
SELECT pg_temp.igual('1) a gorjeta entrou', (SELECT string_agg(g.forma || ' ' || g.valor_cents, ',') FROM private.brizu_gorjetas g WHERE g.comanda_id = pg_temp.id('c:um')), 'pix 700');
SELECT pg_temp.igual('1) já fechada', pg_temp.le('recepcao', 'um', 'coberta_por'), NULL);
SELECT pg_temp.igual('1) duas vezes não', pg_temp.fecha('recepcao', 'um'), 'comanda_nao_esta_aberta');

-- 2)
SELECT pg_temp.marca('dois', 'Corte');
SELECT pg_temp.igual('2) com forma', pg_temp.fecha('recepcao', 'dois', 'cash'), 'comanda_sem_itens');
SELECT pg_temp.igual('2) com formas', pg_temp.fecha('recepcao', 'dois', _formas => '{"cash": 100, "pix": 100}'), 'comanda_sem_itens');
SELECT pg_temp.igual('2) com desconto', pg_temp.fecha('recepcao', 'dois', _desconto => 100), 'comanda_sem_itens');
SELECT pg_temp.igual('2) com cupom', pg_temp.fecha('recepcao', 'dois', _cupom => 'VOLTA10'), 'comanda_sem_itens');
SELECT pg_temp.igual('2) profissional', pg_temp.fecha('ana_conta', 'dois'), '42501');
SELECT pg_temp.igual('2) cliente', pg_temp.fecha('bruna_conta', 'dois'), '42501');
SELECT pg_temp.igual('2) estranho', pg_temp.fecha('estranho', 'dois'), '42501');
SELECT pg_temp.igual('2) outra dona', pg_temp.fecha('dona_b', 'dois'), '42501');
SELECT pg_temp.igual('2) outra dona, pela loja dela', pg_temp.fecha('dona_b', 'dois', _loja => 'loja_b'), 'comanda_nao_encontrada');
SELECT pg_temp.igual('2) profissional não lê', pg_temp.le('ana_conta', 'dois', 'coberta_por'), '42501');
SELECT pg_temp.igual('2) cliente não lê', pg_temp.le('bruna_conta', 'dois', 'coberta_por'), '42501');
SELECT pg_temp.igual('2) outra dona não lê', pg_temp.le('dona_b', 'dois', 'coberta_por'), '42501');
SELECT pg_temp.igual('2) segue aberta', pg_temp.comanda('dois'), 'open 0 receitas 0');
-- vazia e sem clube: a de sempre
INSERT INTO ids SELECT 'c:vazia', gen_random_uuid();
INSERT INTO public.comandas (id, shop_id) VALUES (pg_temp.id('c:vazia'), pg_temp.id('loja'));
SELECT pg_temp.igual('2) sem clube não conclui', pg_temp.fecha('dona', 'vazia'), 'comanda_sem_itens');
SELECT pg_temp.igual('2) e a tela não oferece', pg_temp.le('dona', 'vazia', 'coberta_por'), NULL);

-- 3)
INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
VALUES (pg_temp.id('c:dois'), pg_temp.id('loja'), 'service', 'Barba do acompanhante', 3000, 1, 3000);
SELECT pg_temp.igual('3) com item, a tela não oferece', pg_temp.le('recepcao', 'dois', 'coberta_por'), NULL);
SELECT pg_temp.igual('3) sem forma', pg_temp.fecha('recepcao', 'dois'), 'forma_de_pagamento_invalida');
SELECT pg_temp.igual('3) dinheiro, caixa fechado', pg_temp.fecha('recepcao', 'dois', 'cash'), '3000 false');
SELECT pg_temp.igual('3) cobrou só o acompanhante', pg_temp.comanda('dois'), 'closed cash 3000 receitas 1');

-- 4)
-- os 90 no Pix são a mensalidade, que o quadro soma desde a 20261124003520; a comanda do clube não aparece
SELECT pg_temp.igual('4) das comandas, só a cobrada', pg_temp.quadro(), '1 cash 1 3000, pix 1 9000');

-- 5)
SELECT pg_temp.igual('5) ficou fora do caixa', pg_temp.le('recepcao', 'dois', 'fora_do_caixa'), 'true');
SELECT pg_temp.igual('5) a do clube não', pg_temp.le('recepcao', 'um', 'fora_do_caixa'), 'false');
SELECT pg_temp.igual('5) abre o caixa', pg_temp.tenta('recepcao', format('SELECT public.brizu_abrir_caixa(%L, 0, NULL) ->> ''ok''', pg_temp.id('loja'))), 'true');
DO $cinco$
DECLARE x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES ('pix', 'pix', NULL::jsonb, '2000 true'), ('gaveta', 'cash', NULL, '2000 true'),
                                 ('parte', NULL, '{"cash": 500, "pix": 1500}', '2000 true')) AS v(nome, forma, formas, resposta) LOOP
    INSERT INTO ids VALUES ('c:' || x.nome, gen_random_uuid());
    INSERT INTO public.comandas (id, shop_id) VALUES (pg_temp.id('c:' || x.nome), pg_temp.id('loja'));
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('c:' || x.nome), pg_temp.id('loja'), 'product', 'Pomada', 2000, 1, 2000);
    PERFORM pg_temp.igual('5) fecha ' || x.nome, pg_temp.fecha('recepcao', x.nome, x.forma, _formas => x.formas), x.resposta);
    PERFORM pg_temp.igual('5) dentro do caixa: ' || x.nome, pg_temp.le('recepcao', x.nome, 'fora_do_caixa'), 'false');
  END LOOP;
END $cinco$;
-- a mesma venda sem o caixa: só a parte em dinheiro marca
UPDATE public.finance_entries SET cash_session_id = NULL WHERE comanda_id IN (pg_temp.id('c:pix'), pg_temp.id('c:parte'));
SELECT pg_temp.igual('5) Pix fora do caixa não marca', pg_temp.le('recepcao', 'pix', 'fora_do_caixa'), 'false');
SELECT pg_temp.igual('5) parte em dinheiro marca', pg_temp.le('recepcao', 'parte', 'fora_do_caixa'), 'true');

-- 6)
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT public.complete_appointment_with_consumption(pg_temp.id('um'), pg_temp.id('dona'));
SELECT pg_temp.igual('6) concluído sem receita', pg_temp.comanda('um'), 'closed clube 0 receitas 0');
UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('um');
SELECT pg_temp.igual('6) desfeito devolve o uso', (SELECT count(*)::text FROM private.usos_do_clube WHERE appointment_id = pg_temp.id('um')), '0');
-- pela situação: a rotina de cima já rodou para este atendimento, e a segunda vez dela não muda nada
UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id('um');
SELECT pg_temp.igual('6) concluído de novo', pg_temp.comanda('um') || ' usos '
  || (SELECT count(*) FROM private.usos_do_clube WHERE appointment_id = pg_temp.id('um')), 'closed clube 0 receitas 0 usos 1');

-- 7)
DO $sete$
DECLARE v uuid;
BEGIN
  INSERT INTO public.service_packages (shop_id, service_ids, name, total_sessions, price_cents, validity_days, active)
  VALUES (pg_temp.id('loja'), ARRAY[pg_temp.id('Barba')], 'Pacote prova', 3, 9000, 90, true) RETURNING id INTO v;
  v := pg_temp.tenta('dona', format('SELECT r.client_package_id FROM public.brizu_vender_pacote(%L, %L, %L, ''pix'', gen_random_uuid(), NULL, NULL) r',
    pg_temp.id('loja'), pg_temp.id('bruna'), v))::uuid;
  INSERT INTO ids VALUES ('pacote', v);
END $sete$;
CREATE FUNCTION pg_temp.usadas() RETURNS text LANGUAGE sql AS $f$
  SELECT sessions_used || ' ' || status FROM public.client_packages WHERE id = pg_temp.id('pacote') $f$;
-- como brizu_agendar_com_pacote deixa: preço zero, a sessão baixada e a ligação no histórico
SELECT pg_temp.marca('sessao', 'Barba', 'pacote');
SELECT pg_temp.igual('7) baixada na reserva', pg_temp.usadas(), '1 active');
SELECT pg_temp.igual('7) a tela sabe', pg_temp.le('recepcao', 'sessao', 'coberta_por'), 'pacote');
SELECT pg_temp.igual('7) com forma, não', pg_temp.fecha('recepcao', 'sessao', 'cash'), 'comanda_sem_itens');
SELECT pg_temp.igual('7) conclui', pg_temp.fecha('recepcao', 'sessao'), '0 false');
SELECT pg_temp.igual('7) sem receita', pg_temp.comanda('sessao'), 'closed pacote 0 receitas 0');
SELECT pg_temp.igual('7) não baixou de novo', pg_temp.usadas(), '1 active');
SELECT pg_temp.igual('7) duas vezes não', pg_temp.fecha('recepcao', 'sessao'), 'comanda_nao_esta_aberta');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('sessao');
SELECT pg_temp.igual('7) cancelar devolve', pg_temp.usadas(), '0 active');
SELECT pg_temp.igual('7) uma devolução só', (SELECT count(*)::text FROM public.appointment_status_history
  WHERE appointment_id = pg_temp.id('sessao') AND evento = 'pacote_estorno'), '1');
SELECT pg_temp.igual('7) e fica fora do quadro', (SELECT (pg_temp.quadro() ~ 'pacote|clube')::text), 'false');

-- a forma sem cobrança só existe com total zero
DO $trava$
BEGIN
  UPDATE public.comandas SET payment_method = 'clube', total_cents = 100 WHERE id = pg_temp.id('c:vazia');
  RAISE EXCEPTION 'FALHOU: comanda do clube com valor' USING ERRCODE = 'P0002';
EXCEPTION WHEN check_violation THEN NULL;
END $trava$;

ROLLBACK;
