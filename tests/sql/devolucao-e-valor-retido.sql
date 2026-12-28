-- Devolução no livro e valor retido (migração 20261124003156), pela API de verdade (roda como supabase_admin;
-- ver scripts/test-db-local.mjs).
--   devolver depois de lançado: uma linha de despesa no dia da confirmação, que aponta para a receita; a receita
--     e o mês dela não mudam; aviso repetido não duplica; parcial lança a parte; a sobra sai antes;
--   devolver o que nunca virou receita não lança nada;
--   estorno que falha depois de confirmado sai do livro, com histórico;
--   comanda fechada depois da devolução: a devolução sai, com histórico, inclusive noutro mês;
--   falta e cancelar mantendo o valor (equipe ou cliente): o retido vira receita; desfazer ou reativar tira;
--   cancelar e devolver numa transação: nada entra no livro; se a devolução falhar de vez, o retido entra;
--   a cobrança da falta desconta o retido; se ele cobre, não há cobrança;
--   a API não grava devolve_receita_id; devolvem a dona e a sócia, e mais ninguém (nem a ex-dona);
--   comissão e pontos do atendimento devolvido ficam como estão (decisão em aberto).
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
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-devolucao-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_rec, v_socia, v_ger, v_adm]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Devolução', 'prova-devolucao-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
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
CREATE FUNCTION pg_temp.devolve(_pag uuid, _valor integer, _chave text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.reserva(_pag, _valor, _chave);
BEGIN
  PERFORM pg_temp.stripe(v, 'succeeded');
  RETURN v;
END $f$;
-- as devoluções da receita do atendimento: valor:no caixa:hoje
CREATE FUNCTION pg_temp.devolucoes(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(d.kind || ':' || d.amount_cents || ':' || (d.cash_session_id IS NOT NULL)::text || ':'
           || (d.entry_date = private.brizu_dia_da_loja(d.shop_id, now()))::text, ',' ORDER BY d.amount_cents), 'nada')
    FROM public.finance_entries d JOIN public.finance_entries r ON r.id = d.devolve_receita_id
   WHERE r.appointment_id = pg_temp.id(_nome)
$f$;
-- receitas menos despesas ligadas ao atendimento
CREATE FUNCTION pg_temp.liquido(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(sum(CASE f.kind WHEN 'income' THEN f.amount_cents ELSE -f.amount_cents END), 0)::text
    FROM public.finance_entries f
   WHERE f.appointment_id = pg_temp.id(_nome)
      OR f.devolve_receita_id IN (SELECT r.id FROM public.finance_entries r WHERE r.appointment_id = pg_temp.id(_nome))
$f$;
CREATE FUNCTION pg_temp.historico(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(h.motivo || ':' || h.valor_antes_cents || '>' || h.valor_depois_cents, ',' ORDER BY h.motivo, h.valor_antes_cents), 'nada')
    FROM public.brizu_historico_do_livro h WHERE h.appointment_id = pg_temp.id(_nome)
$f$;
CREATE FUNCTION pg_temp.cancela(_nome text, _quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT * INTO r FROM public.cancel_appointment(pg_temp.id(_nome), 'prova');
  RESET ROLE;
  RETURN r.ok || ':' || coalesce(r.error, '-');
END $f$;
CREATE FUNCTION pg_temp.falta(_nome text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  v := public.brizu_mudar_status_atendimento(pg_temp.id(_nome), 'no_show');
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.cancela_e_devolve(_nome text, _quem text, _pag uuid, _valor integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  v := public.brizu_cancelar_e_devolver(pg_temp.id(_nome), _pag, _valor);
  RESET ROLE;
  RETURN (v ->> 'ok') || ':' || coalesce(v ->> 'code', '-');
END $f$;
CREATE FUNCTION pg_temp.situacao(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT status::text FROM public.appointments WHERE id = pg_temp.id(_nome)
$f$;

-- o repasse de um estorno que falhou volta ao estabelecimento: o que a 20261124003396 grava quando a transferência se confirma
CREATE FUNCTION pg_temp.refaz(_nome text, _estorno uuid) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.customer_payment_refunds SET repasse_refeito_em = now() WHERE id = _estorno;
  SELECT private.brizu_acertar_devolucoes(pg_temp.id(_nome), _estorno);
$f$;

-- 1) concluído em outubro, devolvido hoje: a receita e o dia dela não mudam; parcial, repetida e o resto
DO $$
DECLARE v_pag uuid; v_dev uuid; v_antes text;
BEGIN
  PERFORM pg_temp.agenda('a1', '2026-10-10 15:00-03');
  v_pag := pg_temp.paga('a1', 2000);
  PERFORM pg_temp.conclui('a1');
  SELECT to_jsonb(f)::text INTO v_antes FROM public.finance_entries f WHERE f.appointment_id = pg_temp.id('a1');
  v_dev := pg_temp.devolve(v_pag, 500, 'a1-parte');
  PERFORM pg_temp.igual(pg_temp.devolucoes('a1'), 'expense:500:false:true', 'devolução parcial: a parte, hoje, fora do caixa');
  PERFORM pg_temp.stripe(v_dev, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.devolucoes('a1'), 'expense:500:false:true', 'o aviso repetido não duplica');
  PERFORM pg_temp.devolve(v_pag, NULL, 'a1-resto');
  PERFORM pg_temp.igual(pg_temp.devolucoes('a1'), 'expense:500:false:true,expense:1500:false:true', 'uma linha por devolução');
  PERFORM pg_temp.igual(pg_temp.liquido('a1'), '3000', 'sobra o que a loja tem a receber no balcão');
  PERFORM pg_temp.igual((SELECT to_jsonb(f)::text FROM public.finance_entries f WHERE f.appointment_id = pg_temp.id('a1')),
    v_antes, 'a receita de outubro não muda');
  PERFORM pg_temp.igual((SELECT created_by::text FROM public.finance_entries WHERE external_ref = 'estorno:' || v_dev),
    pg_temp.id('socia')::text, 'o registro diz quem devolveu');
  -- hoje a comissão e os pontos ficam; mudar isso é decisão da dona
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.loyalty_transactions WHERE appointment_id = pg_temp.id('a1')), '1', 'os pontos ficam');
END $$;

-- 2) a sobra sai antes da receita; devolver antes de concluir não lança nada
DO $$
DECLARE v_pag uuid;
BEGIN
  PERFORM pg_temp.agenda('b1', '2026-10-11 15:00-03');
  v_pag := pg_temp.paga('b1', 6000);
  PERFORM pg_temp.conclui('b1');
  PERFORM pg_temp.devolve(v_pag, 1000, 'b1-sobra');
  PERFORM pg_temp.igual(pg_temp.devolucoes('b1'), 'nada', 'a sobra nunca foi receita');
  PERFORM pg_temp.devolve(v_pag, 700, 'b1-mais');
  PERFORM pg_temp.igual(pg_temp.devolucoes('b1'), 'expense:700:false:true', 'passou da sobra: sai da receita');
  PERFORM pg_temp.agenda('b2', '2026-10-11 16:00-03');
  v_pag := pg_temp.paga('b2', 2000);
  PERFORM pg_temp.devolve(v_pag, NULL, 'b2-antes');
  PERFORM pg_temp.igual(pg_temp.livro('b2'), 'nada', 'sinal que nunca virou receita não entra no livro');
  PERFORM pg_temp.conclui('b2');
  PERFORM pg_temp.igual(pg_temp.livro('b2') || '/' || pg_temp.devolucoes('b2'), '5000:0:-:false/nada', 'concluir depois: receita cheia, sem devolução');
END $$;

-- 3) confirmado e depois desfeito pela Stripe. O valor volta para a PLATAFORMA, e o repasse precisa ser refeito
--    (docs.stripe.com/connect/destination-charges, "Failed refunds"; migração 20261124003311): até lá, o livro não volta
DO $$
DECLARE v_pag uuid; v_dev uuid;
BEGIN
  PERFORM pg_temp.agenda('c1', '2026-10-12 15:00-03');
  v_pag := pg_temp.paga('c1', 2000);
  PERFORM pg_temp.conclui('c1');
  v_dev := pg_temp.devolve(v_pag, 800, 'c1');
  PERFORM pg_temp.stripe(v_dev, 'failed');
  PERFORM pg_temp.igual(pg_temp.devolucoes('c1'), 'expense:800:false:true', 'o valor está com a plataforma: a linha fica');
  -- refeito o repasse (20261124003396), aí sim ela sai, com histórico
  PERFORM pg_temp.refaz('c1', v_dev);
  PERFORM pg_temp.igual(pg_temp.devolucoes('c1'), 'nada', 'repasse refeito: a devolução que não saiu sai do livro');
  PERFORM pg_temp.igual(pg_temp.historico('c1'), 'devolucao_desfeita:800>0', 'com histórico');
  -- a sobra foi devolvida primeiro e falhou: o repasse refeito recompõe a receita
  PERFORM pg_temp.agenda('c2', '2026-10-12 16:00-03');
  v_pag := pg_temp.paga('c2', 6000);
  PERFORM pg_temp.conclui('c2');
  v_dev := pg_temp.devolve(v_pag, 1000, 'c2-sobra');
  PERFORM pg_temp.devolve(v_pag, 1500, 'c2-parte');
  PERFORM pg_temp.stripe(v_dev, 'failed');
  PERFORM pg_temp.igual(pg_temp.devolucoes('c2'), 'expense:1500:false:true', 'até refazer o repasse, a loja tem 35 dos 50');
  PERFORM pg_temp.refaz('c2', v_dev);
  PERFORM pg_temp.igual(pg_temp.devolucoes('c2'), 'expense:500:false:true', 'a loja ficou com 45 dos 50');
  PERFORM pg_temp.igual(pg_temp.historico('c2'), 'devolucao_desfeita:1500>500', 'a linha diminuiu, com histórico');
END $$;

-- 4) concluiu, devolveu e SÓ DEPOIS fechou a comanda. A receita era de outubro e a devolução de hoje: a receita
--    passa para hoje, com o total cobrado no balcão, e a devolução sai. Na outra ordem, o mesmo líquido
DO $$
DECLARE v_pag uuid;
BEGIN
  PERFORM pg_temp.agenda('d1', '2026-10-13 15:00-03');
  v_pag := pg_temp.paga('d1', 2000);
  PERFORM pg_temp.conclui('d1');
  PERFORM pg_temp.devolve(v_pag, NULL, 'd1');
  PERFORM pg_temp.igual(pg_temp.liquido('d1'), '3000', 'antes de fechar');
  PERFORM pg_temp.abre('d1');
  PERFORM pg_temp.igual(pg_temp.fecha('d1', 'pix'), 'true:5000:0:0:-', 'o balcão cobra o total');
  PERFORM pg_temp.igual(pg_temp.livro('d1') || '/' || pg_temp.devolucoes('d1'), '5000:0:pix:true/nada', 'a devolução anterior sai');
  PERFORM pg_temp.igual((SELECT string_agg(dia_antes || '>' || coalesce(dia_depois::text, '-') || ':' || motivo, ',' ORDER BY motivo)
      FROM public.brizu_historico_do_livro WHERE appointment_id = pg_temp.id('d1')),
    '2026-10-13>' || private.brizu_dia_da_loja(pg_temp.id('loja'), now()) || ':comanda_assumiu,'
      || private.brizu_dia_da_loja(pg_temp.id('loja'), now()) || '>-:comanda_refez_devolucao',
    'outubro perde a receita, o dia da devolução perde a devolução e o dia da comanda ganha o total');
  -- a outra ordem: fechou com o sinal e depois devolveu
  PERFORM pg_temp.agenda('d2', '2026-10-13 16:00-03');
  v_pag := pg_temp.paga('d2', 2000);
  PERFORM pg_temp.abre('d2');
  PERFORM pg_temp.fecha('d2', 'pix', 0, 2000);
  PERFORM pg_temp.devolve(v_pag, NULL, 'd2');
  PERFORM pg_temp.igual(pg_temp.livro('d2') || '/' || pg_temp.devolucoes('d2'), '5000:2000:pix:true/expense:2000:false:true', 'fechada: a receita fica e a devolução entra');
  -- desconto de 100% com devolução já lançada: a receita sai e leva a devolução junto
  PERFORM pg_temp.agenda('d3', '2026-10-13 17:00-03');
  v_pag := pg_temp.paga('d3', 2000);
  PERFORM pg_temp.conclui('d3');
  PERFORM pg_temp.devolve(v_pag, NULL, 'd3');
  PERFORM pg_temp.abre('d3');
  PERFORM pg_temp.igual(pg_temp.fecha('d3', 'cash', 5000), 'true:0:0:0:-', 'desconto de 100%');
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  PERFORM pg_temp.igual(pg_temp.livro('d3') || '/' || (SELECT count(*) FROM public.finance_entries f
    WHERE f.devolve_receita_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.finance_entries r WHERE r.id = f.devolve_receita_id)),
    'nada/0', 'nada fica para trás');
END $$;

-- 5) falta com sinal: o retido vira receita, a cobrança desconta, e desfazer tira
DO $$
DECLARE v jsonb; v_pag uuid;
BEGIN
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, no_show_percent) VALUES (pg_temp.id('loja'), true, 50)
  ON CONFLICT (shop_id) DO UPDATE SET enabled = true, no_show_percent = 50;
  PERFORM pg_temp.agenda('e1', now() - interval '3 hours');
  v_pag := pg_temp.paga('e1', 2000);
  v := pg_temp.falta('e1');
  PERFORM pg_temp.igual(v ->> 'charge_amount', '5.00', 'falta de 25 menos 20 retidos');
  PERFORM pg_temp.igual((SELECT charge_amount || ':' || sinal_retido_cents || ':' || charge_status FROM public.barber_no_show_events
    WHERE appointment_id = pg_temp.id('e1')), '5.00:2000:registered', 'o evento guarda a conta');
  PERFORM pg_temp.igual(pg_temp.livro('e1'), '2000:2000:online:false', 'o retido entra no livro, fora do caixa');
  PERFORM pg_temp.igual((SELECT (f.entry_date = private.brizu_dia_da_loja(f.shop_id, now()))::text FROM public.finance_entries f
    WHERE f.appointment_id = pg_temp.id('e1')), 'true', 'no dia da falta');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.commissions WHERE appointment_id = pg_temp.id('e1')), '0', 'sem comissão');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.loyalty_transactions WHERE appointment_id = pg_temp.id('e1')), '0', 'sem pontos');
  PERFORM pg_temp.falta('e1');
  PERFORM pg_temp.igual(pg_temp.livro('e1'), '2000:2000:online:false', 'repetir a falta não duplica');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v := public.brizu_desfazer_falta(pg_temp.id('e1'), 'marcada por engano');
  RESET ROLE;
  PERFORM pg_temp.igual(v ->> 'ok', 'true', 'desfaz');
  PERFORM pg_temp.igual(pg_temp.livro('e1') || '/' || pg_temp.historico('e1'), 'nada/retido_desfeito:2000>0', 'desfazer tira a receita, com histórico');
  PERFORM pg_temp.conclui('e1');
  PERFORM pg_temp.igual(pg_temp.livro('e1'), '5000:2000:-:false', 'e concluir depois lança normalmente');
  -- o sinal cobre: não há o que cobrar
  PERFORM pg_temp.agenda('e2', now() - interval '4 hours');
  PERFORM pg_temp.paga('e2', 3000);
  v := pg_temp.falta('e2');
  PERFORM pg_temp.igual((SELECT charge_amount || ':' || sinal_retido_cents || ':' || charge_status FROM public.barber_no_show_events
    WHERE appointment_id = pg_temp.id('e2')), '0.00:3000:waived', 'o sinal cobre a falta: sem cobrança');
  PERFORM pg_temp.igual(pg_temp.livro('e2'), '3000:3000:online:false', 'o que ficou entra inteiro');
  -- devolver DEPOIS da falta: quem devolve abre mão. Nem a cobrança já calculada nem a dispensada aumentam
  PERFORM pg_temp.agenda('e4', now() - interval '6 hours');
  v_pag := pg_temp.paga('e4', 2000);
  PERFORM pg_temp.falta('e4');
  PERFORM pg_temp.devolve(v_pag, 2000, 'e4');
  PERFORM pg_temp.devolve((SELECT id FROM public.customer_payments WHERE appointment_id = pg_temp.id('e2')), 3000, 'e2');
  PERFORM pg_temp.igual((SELECT string_agg(charge_amount || ':' || sinal_retido_cents || ':' || charge_status, ',' ORDER BY charge_amount)
    FROM public.barber_no_show_events WHERE appointment_id IN (pg_temp.id('e2'), pg_temp.id('e4'))),
    '0.00:3000:waived,5.00:2000:registered', 'a cobrança da falta não muda sozinha');
  PERFORM pg_temp.igual(pg_temp.liquido('e4') || '/' || pg_temp.devolucoes('e4'), '0/expense:2000:false:true', 'uma devolução no livro, e líquido zero');
  -- sem sinal: como antes
  PERFORM pg_temp.agenda('e3', now() - interval '5 hours');
  v := pg_temp.falta('e3');
  PERFORM pg_temp.igual((v ->> 'charge_amount') || '/' || pg_temp.livro('e3'), '25.00/nada', 'sem sinal, a cobrança é a de sempre');
END $$;

-- 6) cancelar e manter o valor: pela equipe e pelo cliente; devolver depois; reativar
DO $$
DECLARE v_pag uuid;
BEGIN
  PERFORM pg_temp.agenda('f1', now() + interval '2 days');
  v_pag := pg_temp.paga('f1', 2000);
  PERFORM pg_temp.igual(pg_temp.cancela('f1', 'recepcao'), 'true:-', 'a recepção cancela');
  PERFORM pg_temp.igual(pg_temp.livro('f1'), '2000:2000:online:false', 'o que ficou entra');
  PERFORM pg_temp.devolve(v_pag, NULL, 'f1');
  PERFORM pg_temp.igual(pg_temp.liquido('f1'), '0', 'devolver depois compensa');
  UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('f1');
  PERFORM pg_temp.igual(pg_temp.livro('f1') || '/' || pg_temp.devolucoes('f1'), 'nada/nada', 'reativar tira a receita e a devolução dela');
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET auth_user_id = pg_temp.id('ana') WHERE id = pg_temp.id('cliente');
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('ana');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.agenda('f2', now() + interval '3 days');
  PERFORM pg_temp.paga('f2', 1500);
  PERFORM pg_temp.igual(pg_temp.cancela('f2', 'ana'), 'true:-', 'o cliente cancela');
  PERFORM pg_temp.igual(pg_temp.livro('f2'), '1500:1500:online:false', 'o mesmo pelo cliente');
  -- sem pagamento, e o que já tinha receita
  PERFORM pg_temp.agenda('f3', now() + interval '4 days');
  PERFORM pg_temp.cancela('f3', 'recepcao');
  PERFORM pg_temp.igual(pg_temp.livro('f3'), 'nada', 'sem pagamento, nada');
  PERFORM pg_temp.agenda('f4', '2026-10-14 15:00-03');
  PERFORM pg_temp.paga('f4', 2000);
  PERFORM pg_temp.conclui('f4');
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('f4');
  PERFORM pg_temp.igual(pg_temp.livro('f4'), '5000:2000:-:false', 'quem já tem receita não ganha outra');
  PERFORM pg_temp.agenda('f5', '2026-10-15 15:00-03');
  PERFORM pg_temp.paga('f5', 6000);
  PERFORM pg_temp.conclui('f5');
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('f5');
  PERFORM pg_temp.igual(pg_temp.livro('f5'), '5000:5000:online:false', 'a receita da conclusão não vira a do retido, nem com sobra');
  -- devolução que não saiu num atendimento de pé: continua sinal, não receita
  PERFORM pg_temp.agenda('f6', now() + interval '10 days');
  v_pag := pg_temp.paga('f6', 2000);
  PERFORM pg_temp.stripe(pg_temp.reserva(v_pag, 500, 'f6'), 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.livro('f6'), 'nada', 'atendimento de pé não retém');
END $$;

-- 7) cancelar e devolver na mesma transação
DO $$
DECLARE v_pag uuid; v_res uuid;
BEGIN
  PERFORM pg_temp.agenda('g1', now() + interval '5 days');
  v_pag := pg_temp.paga('g1', 2000);
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'gerente', v_pag, 2000), 'false:NAO_ENCONTRADO', 'gerente não devolve');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'admin', v_pag, 2000), 'false:NAO_ENCONTRADO', 'admin não devolve');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'recepcao', v_pag, 2000), 'false:NAO_ENCONTRADO', 'recepção não devolve');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'dona', v_pag, 2500), 'false:VALOR_MUDOU', 'valor acima do saldo: recusa');
  PERFORM pg_temp.igual(pg_temp.situacao('g1'), 'confirmed', 'recusado não cancela');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'socia', v_pag, 2000), 'true:-', 'a sócia cancela e devolve');
  PERFORM pg_temp.igual(pg_temp.situacao('g1') || '/' || pg_temp.livro('g1'), 'canceled/nada', 'cancelou, e nada entra no livro');
  SELECT id INTO v_res FROM public.customer_payment_refunds WHERE payment_id = v_pag;
  PERFORM pg_temp.igual((SELECT status || ':' || idempotency_key || ':' || requested_by FROM public.customer_payment_refunds WHERE id = v_res),
    'RESERVED:' || v_pag || ':cancelamento:' || pg_temp.id('g1') || ':' || v_pag || ':' || pg_temp.id('socia'),
    'a decisão fica gravada com o cancelamento, na chave que o servidor usa');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g1', 'dona', v_pag, 2000), 'true:JA_CANCELADO', 'repetir não devolve de novo');
  PERFORM pg_temp.stripe(v_res, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.livro('g1'), 'nada', 'confirmada: continua sem nada');
  -- a devolução falhou de vez: o dinheiro ficou, e o livro diz
  PERFORM pg_temp.agenda('g2', now() + interval '6 days');
  v_pag := pg_temp.paga('g2', 2000);
  PERFORM pg_temp.cancela_e_devolve('g2', 'dona', v_pag, 2000);
  SELECT id INTO v_res FROM public.customer_payment_refunds WHERE payment_id = v_pag;
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.livro('g2'), '2000:2000:online:false', 'a devolução não saiu: o valor ficou na loja');
  PERFORM pg_temp.stripe(v_res, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.liquido('g2'), '0', 'e saiu depois: compensa');
  -- desfeita pela Stripe depois de confirmada: o valor está com a plataforma. Refeito o repasse, o retido volta a ser o
  -- que era, sem somar duas vezes
  PERFORM pg_temp.stripe(v_res, 'failed');
  PERFORM pg_temp.igual(pg_temp.liquido('g2'), '0', 'desfeita: a loja ainda não tem os 20');
  PERFORM pg_temp.refaz('g2', v_res);
  PERFORM pg_temp.igual(pg_temp.livro('g2') || '/' || pg_temp.devolucoes('g2'), '2000:2000:online:false/nada', 'desfeita: ficam os 20');
  -- reativado, a mesma chave só acharia a reserva fechada: não cancela sem devolver (mesmo valor, e valor diferente)
  UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('g2');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g2', 'dona', v_pag, 2000), 'false:DEVOLUCAO_JA_PEDIDA', 'reserva antiga: recusa');
  PERFORM pg_temp.devolve(v_pag, 500, 'g2-parte');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g2', 'dona', v_pag, 1500), 'false:DEVOLUCAO_JA_PEDIDA', 'chave de outro valor: recusa');
  PERFORM pg_temp.igual(pg_temp.situacao('g2') || '/' || (SELECT count(*) FROM public.customer_payment_refunds WHERE payment_id = v_pag),
    'confirmed/2', 'não cancela nem cria devolução');
  -- devolução parcial pedida antes de cancelar: entra o resto; se ela falhar, entra tudo, com histórico
  PERFORM pg_temp.agenda('g4', now() + interval '8 days');
  v_pag := pg_temp.paga('g4', 2000);
  v_res := pg_temp.reserva(v_pag, 500, 'g4-parte');
  PERFORM pg_temp.cancela('g4', 'recepcao');
  PERFORM pg_temp.igual(pg_temp.livro('g4'), '1500:1500:online:false', 'só o que não está sendo devolvido');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.igual(pg_temp.livro('g4') || '/' || pg_temp.historico('g4'), '2000:2000:online:false/retido_corrigido:1500>2000', 'a parcial não saiu: ficou tudo');
  -- pagamento de outro atendimento
  PERFORM pg_temp.agenda('g3', now() + interval '7 days');
  PERFORM pg_temp.agenda('g5', now() + interval '9 days');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('g3', 'dona', pg_temp.paga('g5', 1200), 1200), 'false:VALOR_MUDOU', 'pagamento de outro atendimento: recusa');
  PERFORM pg_temp.igual(pg_temp.situacao('g3'), 'confirmed', 'e não cancela');
END $$;

-- 8) a API: ninguém grava a marca, nem a dona; quem lê o pagamento é quem pode devolver
DO $$
DECLARE v_rec uuid; v_quem text; v_n integer; v_passou text := '';
BEGIN
  SELECT id INTO v_rec FROM public.finance_entries WHERE appointment_id = pg_temp.id('a1');
  FOREACH v_quem IN ARRAY ARRAY['dona', 'socia', 'gerente'] LOOP
    PERFORM pg_temp.como(pg_temp.id(v_quem));
    BEGIN
      INSERT INTO public.finance_entries (shop_id, kind, amount_cents, created_by, devolve_receita_id)
      VALUES (pg_temp.id('loja'), 'expense', 100, pg_temp.id(v_quem), v_rec);
      v_passou := v_passou || v_quem || ' ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.igual(v_passou, '', 'a API gravou devolve_receita_id');
  FOREACH v_quem IN ARRAY ARRAY['dona', 'socia', 'gerente', 'admin', 'recepcao'] LOOP
    PERFORM pg_temp.como(pg_temp.id(v_quem));
    SELECT count(*) INTO v_n FROM public.customer_payments WHERE shop_id = pg_temp.id('loja');
    PERFORM pg_temp.igual((v_n > 0)::text, (v_quem IN ('dona', 'socia'))::text, v_quem || ' lê o pagamento online');
    SELECT count(*) INTO v_n FROM public.customer_payment_refunds WHERE shop_id = pg_temp.id('loja');
    RESET ROLE;
    PERFORM pg_temp.igual((v_n > 0)::text, (v_quem IN ('dona', 'socia'))::text, v_quem || ' lê as devoluções');
  END LOOP;
  -- a despesa comum da dona continua entrando, pela rotina, e a referência externa segue fechada
  PERFORM pg_temp.como(pg_temp.id('dona'));
  IF (public.brizu_lancar(pg_temp.id('loja'), 'expense', 100, current_date - 1, 'pix', NULL, NULL, false, gen_random_uuid()) ->> 'ok') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'FALHOU: a dona não lançou a despesa comum';
  END IF;
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, created_by, external_ref)
    VALUES (pg_temp.id('loja'), 'income', 100, pg_temp.id('dona'), 'estorno:forjado');
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a API gravou external_ref';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  -- só despesa devolve
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, devolve_receita_id) VALUES (pg_temp.id('loja'), 'income', 100, v_rec);
    RAISE EXCEPTION 'FALHOU: receita marcada como devolução';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- 8b) a sócia de uma loja não lê nem devolve o pagamento de outra; a API também não grava a parte paga online
DO $$
DECLARE v_outra uuid; v_dona2 uuid := gen_random_uuid(); v_pag uuid; v_n integer; v_quem text; v_passou text := '';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona2, 'prova-devolucao-' || v_dona2 || '@teste.invalid', now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY['barbearia'], v_dona2, 'Outra Prova', 'prova-devolucao-' || replace(v_dona2::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_outra;
  INSERT INTO public.customer_payments (shop_id, amount_cents, method, status, provider, provider_payment_id)
  VALUES (v_outra, 900, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(v_outra::text, '-', '')) RETURNING id INTO v_pag;
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key)
  VALUES (v_pag, v_outra, 900, 'FAILED', 'prova-outra-' || v_pag);
  PERFORM pg_temp.como(pg_temp.id('socia'));
  SELECT count(*) INTO v_n FROM public.customer_payments WHERE id = v_pag;
  SELECT v_n + count(*) INTO v_n FROM public.customer_payment_refunds WHERE payment_id = v_pag;
  SELECT v_n + count(*) INTO v_n FROM public.brizu_devolucoes_que_falharam(v_outra);
  RESET ROLE;
  PERFORM pg_temp.igual(v_n::text, '0', 'a sócia de outra loja lê o pagamento ou o aviso');
  PERFORM pg_temp.como(v_dona2);
  SELECT count(*) INTO v_n FROM public.brizu_devolucoes_que_falharam(v_outra);
  RESET ROLE;
  PERFORM pg_temp.igual(v_n::text, '1', 'a dona dela lê o aviso');
  FOREACH v_quem IN ARRAY ARRAY['dona', 'socia', 'gerente'] LOOP
    PERFORM pg_temp.como(pg_temp.id(v_quem));
    BEGIN
      INSERT INTO public.finance_entries (shop_id, kind, amount_cents, created_by, pago_online_cents)
      VALUES (pg_temp.id('loja'), 'income', 100, pg_temp.id(v_quem), 100);
      v_passou := v_passou || v_quem || ' ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      UPDATE public.finance_entries SET pago_online_cents = amount_cents WHERE shop_id = pg_temp.id('loja') AND kind = 'income' AND appointment_id IS NULL;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN v_passou := v_passou || v_quem || '(update) '; END IF;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.igual(v_passou, '', 'a API gravou pago_online_cents');
END $$;

-- a receita do valor mantido: valor:online:forma:no caixa:hoje:pela sócia
CREATE FUNCTION pg_temp.mantido(_estorno uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT string_agg(concat_ws(':', f.amount_cents, f.pago_online_cents, f.payment_method, (f.cash_session_id IS NOT NULL)::text,
           (f.entry_date = private.brizu_dia_da_loja(f.shop_id, now()))::text, (f.created_by = pg_temp.id('socia'))::text), ',')
    FROM public.finance_entries f WHERE f.external_ref = 'ficou:' || _estorno AND f.kind = 'income'
$f$;

-- 8c) o aviso de devolução que falhou: a gestão vê, só a dona e a sócia resolvem, e tentar de novo tira
DO $$
DECLARE v_pag uuid; v_res uuid; v_quem text; v_veio text := '';
BEGIN
  DELETE FROM public.customer_payment_refunds WHERE shop_id = pg_temp.id('loja') AND status IN ('FAILED', 'CANCELED');
  -- comanda fechada com a devolução em andamento: cobrou no balcão o que estava voltando. Aí a devolução falha
  PERFORM pg_temp.agenda('i1', now() - interval '7 hours');
  v_pag := pg_temp.paga('i1', 2000);
  v_res := pg_temp.reserva(v_pag, 2000, 'i1');
  PERFORM pg_temp.abre('i1');
  PERFORM pg_temp.fecha('i1', 'pix', 0, 0);
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))), '0', 'em andamento não é falha');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  FOREACH v_quem IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana'] LOOP
    PERFORM pg_temp.como(pg_temp.id(v_quem));
    v_veio := v_veio || v_quem || '=' || coalesce((SELECT string_agg(concat_ws(':', x.cliente, x.situacao, x.valor_cents, x.fora_do_livro_cents, x.pode_devolver), ',')
      FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja')) x), 'nada') || ' ';
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.igual(v_veio, 'dona=Cliente Prova:confirmed:2000:2000:t socia=Cliente Prova:confirmed:2000:2000:t '
    || 'admin=Cliente Prova:confirmed:2000:2000:f gerente=Cliente Prova:confirmed:2000:2000:f recepcao=nada ana=nada ', 'quem vê o aviso');
  FOREACH v_quem IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana'] LOOP
    PERFORM pg_temp.como(pg_temp.id(v_quem));
    PERFORM pg_temp.confere(NOT public.brizu_ficar_com_o_valor(v_res), v_quem || ' resolveu o aviso');
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM pg_temp.confere(public.brizu_ficar_com_o_valor(v_res), 'a sócia decide');
  PERFORM pg_temp.confere(NOT public.brizu_ficar_com_o_valor(v_res), 'uma vez só');
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.mantido(v_res), '2000:2000:online:false:true:true', 'o que estava fora do livro entrou, hoje, fora do caixa, por quem decidiu');
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))), '0', 'decidido: some');
  RESET ROLE;
  PERFORM pg_temp.igual((SELECT (conferida_por = pg_temp.id('socia'))::text FROM public.customer_payment_refunds WHERE id = v_res), 'true', 'com quem decidiu');
  -- saiu na Stripe e ela desfez depois: é outra falha, e o aviso volta
  PERFORM pg_temp.stripe(v_res, 'succeeded');
  PERFORM pg_temp.igual(pg_temp.devolucoes('i1'), 'expense:2000:false:true', 'saiu depois de mantido: a devolução compensa');
  PERFORM pg_temp.stripe(v_res, 'failed');
  PERFORM pg_temp.igual(pg_temp.devolucoes('i1'), 'expense:2000:false:true', 'desfeita: o valor ainda está com a plataforma');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))), '0', 'e não há o que a dona decidir');
  PERFORM pg_temp.confere(NOT public.brizu_ficar_com_o_valor(v_res), 'ficou com um valor que não está com ela');
  RESET ROLE;
  PERFORM pg_temp.refaz('i1', v_res);
  PERFORM pg_temp.igual(pg_temp.devolucoes('i1') || '/' || pg_temp.mantido(v_res), 'nada/2000:2000:online:false:true:true', 'e desfeita: continua mantido uma vez');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.igual((SELECT string_agg(valor_cents || ':' || fora_do_livro_cents, ',') FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))), '2000:0', 'falhou de novo: volta, e o livro já tem o valor');
  PERFORM pg_temp.confere(public.brizu_ficar_com_o_valor(v_res), 'decide de novo');
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.mantido(v_res), '2000:2000:online:false:true:true', 'sem lançar outra vez');
  UPDATE public.customer_payment_refunds SET conferida_em = NULL WHERE id = v_res;
  -- tentou de novo depois da falha: a antiga não aparece mais
  UPDATE public.customer_payment_refunds SET updated_at = now() - interval '1 minute' WHERE id = v_res;
  PERFORM pg_temp.reserva(v_pag, 2000, 'i1-de-novo');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))), '0', 'nova tentativa: some');
  RESET ROLE;
  -- cancelado: o valor já está no livro como retido
  PERFORM pg_temp.agenda('i2', now() + interval '12 days');
  v_pag := pg_temp.paga('i2', 700);
  PERFORM pg_temp.cancela_e_devolve('i2', 'dona', v_pag, 700);
  PERFORM pg_temp.stripe((SELECT id FROM public.customer_payment_refunds WHERE payment_id = v_pag), 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.igual((SELECT string_agg(situacao || ':' || valor_cents || ':' || fora_do_livro_cents, ',') FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))),
    'canceled:700:0', 'cancelado e recusado pela Stripe: avisa, e o livro já tem');
  PERFORM public.brizu_ficar_com_o_valor((SELECT estorno_id FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))));
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('i2') || '/' || coalesce(pg_temp.mantido((SELECT id FROM public.customer_payment_refunds WHERE payment_id = v_pag)), 'nada'),
    '700:700:online:false/nada', 'ficar com o que já é retido não lança de novo');
  -- concluído, mantido e só depois cobrado na comanda: ela já desconta o valor online
  PERFORM pg_temp.agenda('i3', now() - interval '8 hours');
  v_pag := pg_temp.paga('i3', 2000);
  v_res := pg_temp.reserva(v_pag, 2000, 'i3');
  PERFORM pg_temp.conclui('i3');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.brizu_ficar_com_o_valor(v_res);
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('i3') || '/' || coalesce(pg_temp.mantido(v_res), 'nada'), '5000:2000:-:false/nada', 'concluído sem comanda: o valor é parte do preço que já está no livro');
  PERFORM pg_temp.abre('i3');
  PERFORM pg_temp.fecha('i3', 'pix', 0, 2000);
  PERFORM pg_temp.igual(pg_temp.livro('i3') || '/' || coalesce(pg_temp.mantido(v_res), 'nada'), '5000:2000:pix:true/nada', 'a comanda conta o valor uma vez');
  -- o ataque de 26/12: concluído, pago depois pelo link, devolução recusada. O preço é um só
  PERFORM pg_temp.agenda('i4', now() - interval '9 hours');
  PERFORM pg_temp.conclui('i4');
  v_pag := pg_temp.paga('i4', 5000);
  v_res := pg_temp.reserva(v_pag, 5000, 'i4');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM pg_temp.igual((SELECT string_agg(valor_cents || ':' || fora_do_livro_cents, ',') FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))),
    '5000:0', 'o aviso não promete receita nova');
  PERFORM pg_temp.confere(public.brizu_ficar_com_o_valor(v_res), 'a sócia fica com o valor');
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('i4') || '/' || coalesce(pg_temp.mantido(v_res), 'nada'), '5000:5000:online:false/nada', 'cobrou 50, tem 50');
  -- pagou mais que o preço: só o que passa entra a mais, e o aviso diz só isso
  PERFORM pg_temp.agenda('i5', now() - interval '10 hours');
  PERFORM pg_temp.conclui('i5');
  v_pag := pg_temp.paga('i5', 6000);
  v_res := pg_temp.reserva(v_pag, 6000, 'i5');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM pg_temp.igual((SELECT string_agg(valor_cents || ':' || fora_do_livro_cents, ',') FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))),
    '6000:1000', 'o aviso diz só o que passa do preço');
  PERFORM public.brizu_ficar_com_o_valor(v_res);
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('i5') || '/' || pg_temp.mantido(v_res), '5000:5000:online:false/1000:1000:online:false:true:true', 'o preço, e o que passou dele');
  -- comanda com 100% de desconto e o sinal na loja: a receita dele é a do atendimento, e devolver depois a acha
  PERFORM pg_temp.agenda('i6', now() - interval '11 hours');
  v_pag := pg_temp.paga('i6', 2000);
  PERFORM pg_temp.abre('i6');
  PERFORM pg_temp.fecha('i6', 'pix', 5000, 2000);
  v_res := pg_temp.reserva(v_pag, 2000, 'i6');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM public.brizu_ficar_com_o_valor(v_res);
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.livro('i6'), '2000:2000:online:false', 'o que ficou, sem o preço que ninguém pagou');
  PERFORM pg_temp.devolve(v_pag, 2000, 'i6-de-novo');
  PERFORM pg_temp.igual(pg_temp.liquido('i6'), '0', 'devolvido depois: compensa');
  -- pagamento sem atendimento (o app não cria): ficar com ele não some com o aviso sem lançar nada
  INSERT INTO public.customer_payments (shop_id, amount_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), 900, 'CARD', 'PAID', 'STRIPE', 'pi_provasematendimento') RETURNING id INTO v_pag;
  v_res := pg_temp.reserva(v_pag, 900, 'i7');
  PERFORM pg_temp.stripe(v_res, 'nao_criado');
  PERFORM pg_temp.como(pg_temp.id('socia'));
  PERFORM pg_temp.confere(NOT public.brizu_ficar_com_o_valor(v_res), 'sem atendimento, não decide');
  PERFORM pg_temp.igual((SELECT string_agg(valor_cents || ':' || coalesce(situacao, '-'), ',') FROM public.brizu_devolucoes_que_falharam(pg_temp.id('loja'))),
    '900:-', 'e o aviso continua');
  RESET ROLE;
  DELETE FROM public.customer_payment_refunds WHERE id = v_res;
END $$;

-- 8d) cancelar ou marcar falta com a comanda aberta: o serviço sai dela, o resto vira venda avulsa, e o retido fica
CREATE FUNCTION pg_temp.inclui(_nome text, _tipo text, _servico uuid, _valor integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('c:' || _nome), pg_temp.id('loja'), _tipo, _servico, 'Item Prova', _valor, 1, _valor);
  RESET ROLE;
END $f$;
CREATE FUNCTION pg_temp.comanda(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT c.status || ':' || (c.appointment_id IS NOT NULL)::text || ':'
      || coalesce((SELECT string_agg(i.kind || ' ' || i.total_cents, ',' ORDER BY i.kind) FROM public.comanda_items i WHERE i.comanda_id = c.id), 'sem itens')
    FROM public.comandas c WHERE c.id = pg_temp.id('c:' || _nome)
$f$;
DO $$
DECLARE v_outro uuid;
BEGIN
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja'), 'Barba Prova', 13, 30) RETURNING id INTO v_outro;
  PERFORM pg_temp.agenda('j1', now() + interval '20 days');
  PERFORM pg_temp.paga('j1', 2000);
  PERFORM pg_temp.abre('j1');
  PERFORM pg_temp.inclui('j1', 'product', NULL, 700);
  PERFORM pg_temp.cancela('j1', 'recepcao');
  PERFORM pg_temp.igual(pg_temp.comanda('j1'), 'open:false:product 700', 'fica só o produto, sem o atendimento');
  PERFORM pg_temp.igual(pg_temp.fecha('j1', 'pix', 700, 0), 'true:0:0:0:-', 'com 100% de desconto');
  PERFORM pg_temp.igual(pg_temp.livro('j1') || '/' || pg_temp.historico('j1'), '2000:2000:online:false/nada', 'o retido não é da comanda');
  -- falta, com outro serviço e desconto parcial: o online não paga a barba
  PERFORM pg_temp.agenda('j2', now() - interval '12 hours');
  PERFORM pg_temp.paga('j2', 2000);
  PERFORM pg_temp.abre('j2');
  PERFORM pg_temp.inclui('j2', 'service', v_outro, 1300);
  PERFORM pg_temp.falta('j2');
  PERFORM pg_temp.igual(pg_temp.comanda('j2'), 'open:false:service 1300', 'a barba é venda avulsa');
  PERFORM pg_temp.igual(pg_temp.fecha('j2', 'pix', 1000, 0), 'true:300:0:0:-', 'cobra só ela');
  PERFORM pg_temp.igual(pg_temp.livro('j2'), '300:0:pix:true,2000:2000:online:false', 'as duas receitas');
  -- desfeita a falta, dá para cobrar o serviço numa comanda nova, e concluir não perde a receita
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.brizu_desfazer_falta(pg_temp.id('j2'), 'marcada por engano');
  RESET ROLE;
  DELETE FROM ids WHERE nome = 'c:j2';
  PERFORM pg_temp.igual(pg_temp.abre('j2'), 'nova:true', 'comanda nova');
  PERFORM pg_temp.igual(pg_temp.comanda('j2'), 'open:true:service 5000', 'com o serviço');
  -- sem mais nada, a comanda sai com o atendimento
  PERFORM pg_temp.agenda('j3', now() + interval '21 days');
  PERFORM pg_temp.abre('j3');
  PERFORM pg_temp.cancela('j3', 'recepcao');
  PERFORM pg_temp.igual(split_part(pg_temp.comanda('j3'), ':', 1), 'canceled', 'só com o serviço: cancela');
  -- o mesmo serviço incluído à parte, para o acompanhante, continua devido
  PERFORM pg_temp.agenda('j4', now() + interval '22 days');
  PERFORM pg_temp.abre('j4');
  UPDATE public.comanda_items SET created_at = now() - interval '1 minute' WHERE comanda_id = pg_temp.id('c:j4');
  PERFORM pg_temp.inclui('j4', 'service', pg_temp.id('serv'), 4000);
  PERFORM pg_temp.cancela('j4', 'recepcao');
  PERFORM pg_temp.igual(pg_temp.comanda('j4'), 'open:false:service 4000', 'sai só o do atendimento');
  -- fora disso o vínculo continua preso, inclusive na comanda fechada de um cancelado
  FOREACH v_outro IN ARRAY ARRAY[pg_temp.id('c:j2'), pg_temp.id('c:j3')] LOOP
    BEGIN
      UPDATE public.comandas SET appointment_id = NULL WHERE id = v_outro;
      RAISE EXCEPTION 'FALHOU: o vínculo da comanda foi desfeito';
    EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
    END;
  END LOOP;
END $$;

-- 9) trocou a dona: a nova devolve, a anterior não, nem lê o pagamento
DO $$
DECLARE v_pag uuid; v_n integer;
BEGIN
  PERFORM pg_temp.agenda('h1', now() + interval '11 days');
  v_pag := pg_temp.paga('h1', 2000);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  UPDATE public.shops SET owner_id = pg_temp.id('socia') WHERE id = pg_temp.id('loja');
  RESET ROLE;
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('h1', 'dona', v_pag, 2000), 'false:NAO_ENCONTRADO', 'a ex-dona não devolve');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO v_n FROM public.customer_payments WHERE shop_id = pg_temp.id('loja');
  RESET ROLE;
  PERFORM pg_temp.igual(v_n::text, '0', 'a ex-dona não lê o pagamento');
  PERFORM pg_temp.igual(pg_temp.cancela_e_devolve('h1', 'socia', v_pag, 2000), 'true:-', 'a dona de agora devolve');
END $$;

-- 10) apagar o estabelecimento leva tudo, sem prender na devolução
DO $$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM pg_temp.confere((SELECT count(*) > 3 FROM public.finance_entries WHERE shop_id = pg_temp.id('loja') AND devolve_receita_id IS NOT NULL), 'há devoluções para levar');
  DELETE FROM public.finance_entries WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')), 'o livro saiu inteiro');
END $$;

ROLLBACK;
