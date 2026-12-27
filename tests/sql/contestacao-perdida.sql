-- Contestação perdida é do estabelecimento (migração 20261124003396), pelas funções de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs):
--   a regra: desligada, venda antiga ou perda antiga não tiram nada; a versão dos termos entra na venda e ninguém a muda;
--   perdida: sai uma vez, com a taxa de volta e a despesa no livro; o aviso repetido, a varredura repetida e a confirmação
--   repetida não mudam nada; parcial, duas contestações e devolvido antes; sem saldo espera e sai uma vez;
--   ganha depois de perdida: volta uma vez, e estornar espera; mudou antes de sair: nada se move;
--   devolução que saiu e falhou: o repasse volta uma vez, com a chave própria ligada;
--   a conversa do cliente fica guardada enquanto está aberta e é solta quando encerra, sem mudar a vez na fila;
--   quem vê: a dona e a sócia; admin, gerente, recepção, profissional, cliente, estranho e ex-membro, nada; a plataforma, pelo servidor;
--   o encerramento do estabelecimento espera; e "baixar meus dados" traz a contestação de quem contestou, e só dela.
-- Transação única e ROLLBACK. Só em banco local/de teste: npm run test:db-local.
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

CREATE FUNCTION pg_temp.paga(_nome text, _valor integer, _status text DEFAULT 'PAID', _devolvido integer DEFAULT 0, _prov text DEFAULT 'STRIPE')
RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.customer_payments
    (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, platform_fee_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), pg_temp.id(_nome), pg_temp.id('cliente'), _valor, 0, _devolvido, _valor / 20,
          CASE _prov WHEN 'LOCAL' THEN 'LOCAL' ELSE 'CARD' END, _status, _prov, 'pi_prova' || replace(gen_random_uuid()::text, '-', ''))
  RETURNING id
$f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid(); v_rec uuid := gen_random_uuid(); v_socia uuid := gen_random_uuid(); v_ger uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_prof uuid; v_serv uuid; v_caixa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-perdida-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_rec, v_socia, v_ger, v_adm]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (v_dona, 'Prova Perdida', 'prova-perdida-' || replace(v_dona::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_ana, 'professional'), (v_loja, v_rec, 'reception'), (v_loja, v_socia, 'owner'), (v_loja, v_ger, 'manager'), (v_loja, v_adm, 'admin') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900003396') RETURNING id INTO v_cli;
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

-- os termos aceitos, como a frente do aceite vai responder
CREATE OR REPLACE FUNCTION private.brizu_termos_aceitos(_shop_id uuid, _quando timestamptz) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
    AS $f$ SELECT nullif(current_setting('prova.termos', true), '')::integer $f$;
CREATE FUNCTION pg_temp.regra(_ligada boolean, _refazer boolean DEFAULT false) RETURNS void LANGUAGE sql AS $f$
  UPDATE private.brizu_regra_da_contestacao SET ligada = _ligada, versao_dos_termos = 3, ligada_em = now() - interval '1 day', refazer_ligado = _refazer
$f$;

-- a varredura: o que ela recebe agora desta loja, tipo:bruto:taxa:recusas
CREATE FUNCTION pg_temp.fila() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT coalesce(string_agg(x.tipo || ':' || x.bruto_cents || ':' || coalesce(x.taxa_cents::text, '-') || ':' || x.recusas, ',' ORDER BY x.tipo, x.bruto_cents), 'nada')
    INTO v FROM public.brizu_repasses_a_fazer(100) AS x;
  RESET ROLE;
  RETURN v;
END $f$;
-- passa o tempo até a próxima tentativa
CREATE FUNCTION pg_temp.venceu() RETURNS void LANGUAGE sql AS $f$
  UPDATE private.brizu_repasses SET tentar_em = clock_timestamp() - interval '1 second' WHERE situacao IN ('reservado', 'enviado')
$f$;
CREATE FUNCTION pg_temp.mov(_pag uuid, _tipo text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM private.brizu_repasses WHERE payment_id = _pag AND tipo = _tipo ORDER BY created_at DESC, id LIMIT 1
$f$;
CREATE FUNCTION pg_temp.movimentos(_pag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(tipo || ':' || situacao || ':' || bruto_cents || ':' || coalesce(motivo, '-'), ',' ORDER BY tipo DESC, bruto_cents DESC), 'nada')
    FROM private.brizu_repasses WHERE payment_id = _pag
$f$;
CREATE FUNCTION pg_temp.vai_sair(_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  SET LOCAL ROLE service_role;
  v := public.brizu_repasse_vai_sair(_id);
  RESET ROLE;
  RETURN v::text;
END $f$;
CREATE FUNCTION pg_temp.feito(_id uuid, _stripe text, _bruto integer, _taxa integer DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SET LOCAL ROLE service_role;
  BEGIN
    v := public.brizu_repasse_feito(_id, _stripe, _bruto, _taxa)::text;
  EXCEPTION WHEN raise_exception THEN v := SQLERRM;
  END;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.recusado(_id uuid, _motivo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_repasse_recusado(_id, _motivo);
  RESET ROLE;
END $f$;
-- a passada inteira de um movimento: fila, conferência e confirmação
CREATE FUNCTION pg_temp.move(_pag uuid, _tipo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_id uuid; v_valor integer;
BEGIN
  PERFORM pg_temp.fila();
  v_id := pg_temp.mov(_pag, _tipo);
  SELECT bruto_cents INTO v_valor FROM private.brizu_repasses WHERE id = v_id;
  RETURN pg_temp.vai_sair(v_id) || ':' || pg_temp.feito(v_id, 'tr_' || replace(v_id::text, '-', ''), v_valor);
END $f$;
-- o livro da loja: descrição:valor das linhas de contestação e devolução deste atendimento
CREATE FUNCTION pg_temp.linhas(_pag uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(f.kind || ':' || f.description || ':' || f.amount_cents, ',' ORDER BY f.kind, f.amount_cents), 'nada')
    FROM public.finance_entries AS f JOIN private.brizu_repasses AS m
      ON f.external_ref IN ('contestacao:' || m.id, 'contestacao_revertida:' || m.id) WHERE m.payment_id = _pag
$f$;
CREATE FUNCTION pg_temp.saldo_do_livro() RETURNS integer LANGUAGE sql STABLE AS $f$
  SELECT coalesce(sum(CASE kind WHEN 'income' THEN amount_cents ELSE -amount_cents END), 0)::integer FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')
$f$;
-- o que a pessoa vê da contestação deste valor: situação:sai do repasse:repasse:líquido:taxa
CREATE FUNCTION pg_temp.ve(_quem text, _valor integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT string_agg(situacao || ':' || sai_do_repasse || ':' || repasse || ':' || coalesce(liquido_cents::text, '-') || ':' || coalesce(taxa_cents::text, '-'), ',')
    INTO v FROM public.brizu_contestacoes_da_loja(pg_temp.id('loja')) WHERE valor_cents = _valor;
  RESET ROLE;
  RETURN coalesce(v, 'nada');
END $f$;
CREATE FUNCTION pg_temp.negativo(_quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT negativo_cents || ':' || (lido_em IS NOT NULL) || ':' || leitura_falhou INTO v FROM public.brizu_saldo_negativo_da_loja(pg_temp.id('loja'));
  RESET ROLE;
  RETURN coalesce(v, 'nada');
END $f$;
CREATE FUNCTION pg_temp.saldo_lido(_negativo integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_gravar_saldo(pg_temp.id('loja'), _negativo);
  RESET ROLE;
END $f$;
CREATE FUNCTION pg_temp.pendente() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT private.brizu_contestacao_ou_divida(pg_temp.id('loja'))::text $f$;
-- o valor de cada prova é diferente: é por ele que a lista acha a linha

-- 1) a regra
DO $$
DECLARE v uuid; v_livro integer;
BEGIN
  PERFORM pg_temp.igual((SELECT ligada || ':' || refazer_ligado FROM private.brizu_regra_da_contestacao), 'false:false', 'a1: nasce desligada');
  PERFORM set_config('prova.termos', '3', true);
  PERFORM pg_temp.agenda('a', '2026-10-01 15:00-03');
  v := pg_temp.paga('a', 2001);
  PERFORM pg_temp.conclui('a');
  v_livro := pg_temp.saldo_do_livro();
  PERFORM pg_temp.banco('dp_a', v, 'lost', 2001);
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'a2: desligada, nada sai');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2001), 'perdida:false:nao_sai:-:-', 'a3: e a dona não lê que vai sair');
  -- perdida antes de ligar: continua com o Brizu
  UPDATE public.customer_payment_disputes SET encerrada_em = now() - interval '2 days' WHERE stripe_dispute_id = 'dp_a';
  PERFORM pg_temp.regra(true);
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'a4: perdida antes de a regra valer');

  -- a venda antiga: o estabelecimento ainda não tinha aceitado
  PERFORM set_config('prova.termos', '', true);
  PERFORM pg_temp.agenda('b', '2026-10-02 15:00-03');
  v := pg_temp.paga('b', 2002);
  PERFORM pg_temp.conclui('b');
  PERFORM set_config('prova.termos', '3', true);
  -- ninguém muda depois a versão gravada na venda, nem o servidor
  SET LOCAL ROLE service_role;
  UPDATE public.customer_payments SET termos_versao = 3 WHERE id = v;
  RESET ROLE;
  PERFORM pg_temp.igual((SELECT coalesce(termos_versao::text, 'nenhuma') FROM public.customer_payments WHERE id = v), 'nenhuma', 'a5: a versão não se escreve depois');
  PERFORM pg_temp.banco('dp_b', v, 'lost', 2002);
  PERFORM pg_temp.igual((SELECT coalesce(termos_versao::text, 'nenhuma') FROM public.customer_payments WHERE id = v), 'nenhuma', 'a6: nem quando o pagamento muda de situação');
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'a7: a venda antiga não tem repasse tirado com a regra ligada');
  -- aceitou uma versão sem a cláusula
  PERFORM set_config('prova.termos', '2', true);
  PERFORM pg_temp.agenda('b2', '2026-10-02 16:00-03');
  v := pg_temp.paga('b2', 2003);
  PERFORM set_config('prova.termos', '3', true);
  PERFORM pg_temp.banco('dp_b2', v, 'lost', 2003);
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'a8: termos de versão anterior');
  -- o pagamento que confirma depois grava a versão do instante em que confirmou
  PERFORM pg_temp.agenda('b3', '2026-10-02 17:00-03');
  v := pg_temp.paga('b3', 2004, 'PROCESSING');
  PERFORM pg_temp.confere((SELECT termos_versao IS NULL FROM public.customer_payments WHERE id = v), 'a9: ainda não pago, nenhuma versão');
  UPDATE public.customer_payments SET status = 'PAID', paid_at = now() WHERE id = v;
  PERFORM pg_temp.igual((SELECT termos_versao::text FROM public.customer_payments WHERE id = v), '3', 'a10: pago, a versão daquele instante');
END $$;

-- 2) perdida: sai uma vez. Ganha depois: volta uma vez
DO $$
DECLARE v uuid; v_livro integer; v_id uuid; v_deu text;
BEGIN
  PERFORM pg_temp.agenda('c', '2026-10-03 15:00-03');
  v := pg_temp.paga('c', 2000);
  PERFORM pg_temp.conclui('c');
  v_livro := pg_temp.saldo_do_livro();
  PERFORM pg_temp.igual(pg_temp.pendente(), 'false', 'b0: nada a acertar');
  PERFORM pg_temp.banco('dp_c', v, 'needs_response');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2000), 'aberta:true:nao_sai:-:-', 'b1: aberta, a dona já sabe o que acontece se perder');
  PERFORM pg_temp.igual(pg_temp.pendente(), 'true', 'b2: aberta segura o encerramento');
  FOR i IN 1..5 LOOP
    PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'lost', 2000, i), 'perdida', 'b3: aviso ' || i);
  END LOOP;
  PERFORM pg_temp.igual(pg_temp.pendente(), 'true', 'b4: perdida, antes de a varredura reservar');
  PERFORM pg_temp.igual(pg_temp.fila(), 'tirar:2000:100:0', 'b5: a fila manda tirar, com a taxa de 5%');
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'b6: a passada seguinte não entrega de novo');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'b7: o livro espera a confirmação');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2000), 'perdida:true:vai_sair:1900:100', 'b8: a dona lê que 19 vão sair');
  v_id := pg_temp.mov(v, 'tirar');
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'true', 'b9: ainda vale');
  -- o servidor caiu depois da Stripe: a varredura volta, acha o movimento lá e só confirma
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.igual(pg_temp.fila(), 'tirar:2000:100:0', 'b10: sem confirmação, volta para a fila');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_c', 2100), 'TRANSFER_MISMATCH', 'b11: mais do que foi pedido é recusado');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_c', 2000, 100), 'true', 'b12: confirmado');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_c', 2000, 100), 'false', 'b13: a mesma confirmação outra vez');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_outro', 2000, 100), 'TRANSFER_MISMATCH', 'b14: outro id da Stripe para o mesmo movimento');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:2000', 'b15: uma despesa');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, (v_livro - 2000)::text, 'b16: o livro perdeu 20');
  PERFORM pg_temp.igual(private.brizu_online_com_a_loja(pg_temp.id('c'))::text, '0', 'b17: nada mais está com o estabelecimento');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2000), 'perdida:true:saiu:1900:100', 'b18: a dona lê que saiu');
  PERFORM pg_temp.banco('dp_c', v, 'lost', 2000, 9);
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'b19: aviso e varredura repetidos depois de feito');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:2000', 'b20: e a despesa continua uma');
  -- a venda da Sofia não vira devolução feita pela casa
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v_deu := public.brizu_sofia_devolvido(pg_temp.id('loja'), now() - interval '1 year')::text;
  RESET ROLE;
  PERFORM pg_temp.igual(v_deu, '0', 'b21: contestação não conta como devolução da casa');

  PERFORM pg_temp.igual(pg_temp.banco('dp_c', v, 'won', 2000, 20), 'ganha', 'c1: o banco mudou a decisão');
  PERFORM pg_temp.igual(pg_temp.pagamento(v), 'PAID:0', 'c2: o pagamento volta ao normal');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2000), 'ganha:true:a_devolver:1900:100', 'c3: a dona lê que o Brizu vai devolver');
  PERFORM pg_temp.igual(pg_temp.pendente(), 'true', 'c4: valor a devolver segura o encerramento');
  BEGIN
    PERFORM pg_temp.reserva(v, 2000, 'prova:c:antes');
    v_deu := 'passou';
  EXCEPTION WHEN raise_exception THEN v_deu := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.igual(v_deu, 'REFUND_TRANSFER_PENDING', 'c5: estornar espera o repasse voltar');
  PERFORM pg_temp.igual(pg_temp.fila(), 'devolver:2000:100:0', 'c6: a fila manda devolver');
  v_id := pg_temp.mov(v, 'devolver');
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'true', 'c7: ainda vale');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'tr_c', 1000), 'TRANSFER_MISMATCH', 'c8: devolver só inteiro');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'tr_c', 2000), 'true', 'c9: voltou');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'tr_c', 2000), 'false', 'c10: uma vez');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:2000,income:Contestação ganha: o valor voltou:2000', 'c11: a receita compensa a despesa');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'c12: o livro volta ao que era');
  PERFORM pg_temp.igual(private.brizu_online_com_a_loja(pg_temp.id('c'))::text, '2000', 'c13: o valor está com o estabelecimento');
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.banco('dp_c', v, 'won', 2000, 21);
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'c14: não devolve duas vezes');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2000), 'ganha:true:voltou:1900:100', 'c15: a dona lê que voltou');
  -- e agora estornar funciona, com a despesa do estorno só
  PERFORM pg_temp.igual(pg_temp.stripe(pg_temp.reserva(v, 2000, 'prova:c:depois'), 'succeeded'), 'SUCCEEDED', 'c16: estornar depois de voltar');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, (v_livro - 2000)::text, 'c17: e o livro perde uma vez');
END $$;

-- 3) quanto sai
DO $$
DECLARE v uuid; v_livro integer; v_id uuid;
BEGIN
  -- contestação de parte do valor
  PERFORM pg_temp.agenda('d', '2026-10-04 15:00-03');
  v := pg_temp.paga('d', 2000);
  PERFORM pg_temp.conclui('d');
  PERFORM pg_temp.banco('dp_d', v, 'lost', 800);
  PERFORM pg_temp.igual(pg_temp.fila(), 'tirar:800:40:0', 'd1: só o contestado, com a taxa na proporção');
  PERFORM pg_temp.igual(pg_temp.move(v, 'tirar'), 'true:true', 'd2: saiu');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:800', 'd3: a despesa é a do contestado');

  -- duas contestações do mesmo pagamento somam mais do que ele
  PERFORM pg_temp.agenda('e', '2026-10-05 15:00-03');
  v := pg_temp.paga('e', 2000);
  PERFORM pg_temp.conclui('e');
  PERFORM pg_temp.banco('dp_e1', v, 'lost', 1200);
  PERFORM pg_temp.banco('dp_e2', v, 'lost', 1200);
  PERFORM pg_temp.igual(pg_temp.fila(), 'tirar:800:40:0,tirar:1200:60:0', 'd4: nunca mais do que o pagamento');

  -- já devolvido ao cliente antes de perder
  PERFORM pg_temp.agenda('f', '2026-10-06 15:00-03');
  v := pg_temp.paga('f', 2000);
  PERFORM pg_temp.conclui('f');
  PERFORM pg_temp.stripe(pg_temp.reserva(v, 500, 'prova:f:parte'), 'succeeded');
  PERFORM pg_temp.banco('dp_f', v, 'lost');
  PERFORM pg_temp.igual(pg_temp.fila(), 'tirar:1500:75:0', 'd5: sem o que o cliente já recebeu');
  PERFORM pg_temp.agenda('g', '2026-10-07 15:00-03');
  v := pg_temp.paga('g', 2005);
  PERFORM pg_temp.conclui('g');
  PERFORM pg_temp.stripe(pg_temp.reserva(v, 2005, 'prova:g:tudo'), 'succeeded');
  v_livro := pg_temp.saldo_do_livro();
  PERFORM pg_temp.banco('dp_g', v, 'lost', 2005);
  PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'd6: devolvido inteiro, nada a tirar');
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'tirar:cancelado:2005:nada_a_reverter', 'd7: o caso fica escrito para uma pessoa conferir');
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.fila();
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'tirar:cancelado:2005:nada_a_reverter', 'd8: e não volta para a fila');
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2005), 'perdida:true:nao_sai:-:-', 'd9: a dona não lê que saiu');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'd10: o livro não muda');

  -- a Stripe só tinha parte a reverter
  PERFORM pg_temp.agenda('h', '2026-10-08 15:00-03');
  v := pg_temp.paga('h', 2000);
  PERFORM pg_temp.conclui('h');
  PERFORM pg_temp.banco('dp_h', v, 'lost');
  PERFORM pg_temp.fila();
  v_id := pg_temp.mov(v, 'tirar');
  PERFORM pg_temp.vai_sair(v_id);
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_h', 1000), 'true', 'd11: metade');
  PERFORM pg_temp.igual((SELECT bruto_cents || ':' || taxa_cents FROM private.brizu_repasses WHERE id = v_id), '1000:50', 'd12: e a taxa na proporção');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:1000', 'd13: o livro segue o que saiu');

  -- ainda era sinal: não havia receita. A conclusão depois não conta o que não está mais lá
  PERFORM pg_temp.agenda('i', '2026-10-09 15:00-03');
  v := pg_temp.paga('i', 2000);
  PERFORM pg_temp.banco('dp_i', v, 'lost');
  PERFORM pg_temp.igual(pg_temp.move(v, 'tirar'), 'true:true', 'd14: saiu antes de concluir');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'nada', 'd15: sem despesa');
  PERFORM pg_temp.conclui('i');
  PERFORM pg_temp.igual((SELECT amount_cents || ':' || pago_online_cents FROM public.finance_entries WHERE appointment_id = pg_temp.id('i')), '5000:0', 'd16: o preço todo a receber no local');
END $$;

-- 4) sem saldo, mudança de ideia e regra desligada no meio
DO $$
DECLARE v uuid; v_id uuid; v_livro integer;
BEGIN
  PERFORM pg_temp.agenda('j', '2026-10-10 15:00-03');
  v := pg_temp.paga('j', 2006);
  PERFORM pg_temp.conclui('j');
  v_livro := pg_temp.saldo_do_livro();
  PERFORM pg_temp.banco('dp_j', v, 'lost', 2006);
  PERFORM pg_temp.fila();
  v_id := pg_temp.mov(v, 'tirar');
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.vai_sair(v_id);
    PERFORM pg_temp.recusado(v_id, 'sem_saldo');
    PERFORM pg_temp.igual(pg_temp.fila(), 'nada', 'e1: recusado, espera antes de tentar (' || i || ')');
    PERFORM pg_temp.confere((SELECT tentar_em BETWEEN statement_timestamp() + interval '50 minutes' * 2 ^ (i - 1) AND statement_timestamp() + interval '61 minutes' * 2 ^ (i - 1)
      FROM private.brizu_repasses WHERE id = v_id), 'e2: a espera dobra (' || i || ')');
    PERFORM pg_temp.venceu();
    -- a recusa conta na chave de idempotência: com a mesma, a Stripe repetiria a recusa por 24 horas
    PERFORM pg_temp.confere(pg_temp.fila() LIKE '%tirar:2006:100:' || i || '%', 'e3: volta com a recusa contada (' || i || ')');
  END LOOP;
  PERFORM pg_temp.igual(pg_temp.ve('dona', 2006), 'perdida:true:sem_saldo:1906:100', 'e4: a dona lê que falta saldo');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'e5: nada saiu, o livro não muda');
  PERFORM pg_temp.vai_sair(v_id);
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_j', 2006), 'true', 'e6: com saldo, saiu');
  PERFORM pg_temp.igual(pg_temp.linhas(v), 'expense:Contestação perdida:2006', 'e7: uma vez só');

  -- ganha antes de sair: nada se move, e perdida de novo volta a valer
  PERFORM pg_temp.agenda('l', '2026-10-11 15:00-03');
  v := pg_temp.paga('l', 2007);
  PERFORM pg_temp.conclui('l');
  PERFORM pg_temp.banco('dp_l', v, 'lost', 2007);
  PERFORM pg_temp.fila();
  PERFORM pg_temp.banco('dp_l', v, 'won', 2007, 5);
  v_id := pg_temp.mov(v, 'tirar');
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'false', 'e8: a decisão mudou, não chama a Stripe');
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'tirar:cancelado:2007:contestacao_mudou', 'e9: cancelado');
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.confere(pg_temp.fila() NOT LIKE '%devolver:2007%', 'e10: nada a devolver do que não saiu');
  PERFORM pg_temp.banco('dp_l', v, 'lost', 2007, 9);
  PERFORM pg_temp.confere(pg_temp.fila() LIKE '%tirar:2007%', 'e11: perdida de novo, volta para a fila');
  -- regra desligada no meio: espera, sem cancelar nem sair
  PERFORM pg_temp.regra(false);
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'false', 'e12: regra desligada, não sai');
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'tirar:reservado:2007:-', 'e13: e não cancela');
  PERFORM pg_temp.regra(true);
  -- a chamada saiu para a Stripe e o banco mudou: não cancela o que pode estar a caminho
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'true', 'e14: enviado');
  PERFORM pg_temp.banco('dp_l', v, 'won', 2007, 12);
  PERFORM pg_temp.igual(pg_temp.vai_sair(v_id), 'false', 'e15: não chama de novo');
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'tirar:enviado:2007:-', 'e16: espera saber se saiu');
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_l', 2007), 'true', 'e17: saiu mesmo');
  PERFORM pg_temp.confere(pg_temp.fila() LIKE '%devolver:2007:100:0%', 'e18: e então volta');
  PERFORM pg_temp.igual(pg_temp.move(v, 'devolver'), 'true:true', 'e19: voltou');

  -- cancelado aqui, e a Stripe mostra que saiu: o dinheiro se moveu, entra no livro e volta
  PERFORM pg_temp.agenda('l2', '2026-10-11 16:00-03');
  v := pg_temp.paga('l2', 2012);
  PERFORM pg_temp.conclui('l2');
  v_livro := pg_temp.saldo_do_livro();
  PERFORM pg_temp.banco('dp_l2', v, 'lost', 2012);
  PERFORM pg_temp.fila();
  v_id := pg_temp.mov(v, 'tirar');
  PERFORM pg_temp.banco('dp_l2', v, 'won', 2012, 5);
  PERFORM pg_temp.vai_sair(v_id);
  PERFORM pg_temp.igual(pg_temp.feito(v_id, 'trr_l2', 2012), 'true', 'e20: cancelado que saiu mesmo assim');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, (v_livro - 2012)::text, 'e21: o livro diz que saiu');
  PERFORM pg_temp.igual(pg_temp.move(v, 'devolver'), 'true:true', 'e22: e volta');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'e23: o livro volta ao que era');
END $$;

-- 5) a devolução que saiu e falhou: o repasse volta com a chave própria
DO $$
DECLARE v uuid; v_res uuid; v_livro integer; v_deu text;
BEGIN
  PERFORM pg_temp.agenda('m', '2026-10-12 15:00-03');
  v := pg_temp.paga('m', 2000);
  PERFORM pg_temp.conclui('m');
  v_livro := pg_temp.saldo_do_livro();
  v_res := pg_temp.reserva(v, 2000, 'prova:m');
  PERFORM pg_temp.stripe(v_res, 'succeeded');
  PERFORM pg_temp.stripe(v_res, 'failed');
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.fila();
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'nada', 'f1: chave desligada, nada volta sozinho');
  PERFORM pg_temp.regra(true, true);
  PERFORM pg_temp.confere(pg_temp.fila() LIKE '%devolver:2000:100:0%', 'f2: ligada, a fila manda devolver');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, (v_livro - 2000)::text, 'f3: o livro espera a confirmação');
  PERFORM pg_temp.igual(pg_temp.move(v, 'devolver'), 'true:true', 'f4: voltou');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'f5: o livro volta ao que era');
  PERFORM pg_temp.confere((SELECT repasse_refeito_em IS NOT NULL FROM public.customer_payment_refunds WHERE id = v_res), 'f6: marcado no estorno');
  PERFORM pg_temp.venceu();
  PERFORM pg_temp.fila();
  PERFORM pg_temp.igual(pg_temp.movimentos(v), 'devolver:feito:2000:-', 'f7: uma vez');
  PERFORM pg_temp.igual(pg_temp.stripe(pg_temp.reserva(v, 2000, 'prova:m:de-novo'), 'succeeded'), 'SUCCEEDED', 'f8: a dona pode devolver de novo');
  PERFORM pg_temp.regra(true);
END $$;

-- 6) a conta negativa
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.saldo_lido(3000);
  PERFORM pg_temp.igual(pg_temp.negativo('dona'), '3000:true:false', 'g1: a dona vê quanto e quando');
  PERFORM pg_temp.igual(pg_temp.negativo('socia'), '3000:true:false', 'g2: a sócia também');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana'] LOOP
    PERFORM pg_temp.igual(pg_temp.negativo(q), 'nada', 'g3: não é assunto de ' || q);
    PERFORM pg_temp.igual(pg_temp.ve(q, 2006), 'nada', 'g4: a contestação também não é de ' || q);
  END LOOP;
  PERFORM pg_temp.igual(pg_temp.ve('socia', 2006), 'perdida:true:saiu:1906:100', 'g5: a sócia vê o repasse');
  PERFORM pg_temp.saldo_lido(NULL);
  PERFORM pg_temp.igual(pg_temp.negativo('dona'), '3000:true:true', 'g6: leitura que falha mantém o valor e diz que falhou');
  PERFORM pg_temp.igual(pg_temp.pendente(), 'true', 'g7: conta negativa segura o encerramento');
  PERFORM pg_temp.saldo_lido(0);
  PERFORM pg_temp.igual(pg_temp.negativo('dona'), 'nada', 'g8: zerou, some');
END $$;

-- 7) quem não pode: a API não lê as tabelas nem chama as funções do servidor; outra loja e cliente não leem nada
DO $$
DECLARE v_estranha uuid := gen_random_uuid(); v_cli_user uuid := gen_random_uuid(); v_ex uuid := gen_random_uuid(); r record; v_outra uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT u, 'prova-perdida-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_estranha, v_cli_user, v_ex]) AS u;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('estranha', v_estranha), ('conta_cliente', v_cli_user), ('ex', v_ex);
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES ('{barbearia}', v_estranha, 'Outra', 'prova-perdida-outra-' || replace(v_estranha::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_outra, v_estranha, 'owner') ON CONFLICT DO NOTHING;
  UPDATE public.clients SET auth_user_id = v_cli_user WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.igual(pg_temp.ve('estranha', 2006), 'nada', 'h1: a dona de outra loja');
  PERFORM pg_temp.igual(pg_temp.ve('conta_cliente', 2006), 'nada', 'h2: o cliente que contestou');
  PERFORM pg_temp.saldo_lido(3000);
  PERFORM pg_temp.igual(pg_temp.negativo('estranha') || ':' || pg_temp.negativo('conta_cliente'), 'nada:nada', 'h3: nem o saldo');
  -- quem era sócia e saiu da equipe: via, e deixa de ver
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), v_ex, 'owner');
  PERFORM pg_temp.igual(pg_temp.ve('ex', 2006) || ' ' || pg_temp.negativo('ex'), 'perdida:true:saiu:1906:100 3000:true:false', 'h3a: enquanto era sócia, via');
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = v_ex;
  PERFORM pg_temp.igual(pg_temp.ve('ex', 2006) || ' ' || pg_temp.negativo('ex'), 'nada nada', 'h3b: saiu da equipe, não vê mais');
  PERFORM pg_temp.saldo_lido(0);
  FOR r IN SELECT p.oid::regprocedure AS f FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE (n.nspname = 'public' AND p.proname IN ('brizu_repasses_a_fazer', 'brizu_repasse_vai_sair', 'brizu_repasse_feito', 'brizu_repasse_recusado',
                     'brizu_saldos_a_ler', 'brizu_gravar_saldo', 'brizu_segurar_conversas_contestadas', 'brizu_plataforma_contestacoes', 'brizu_anotar_contestacao')) LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('authenticated', r.f, 'EXECUTE') AND NOT has_function_privilege('anon', r.f, 'EXECUTE')
      AND has_function_privilege('service_role', r.f, 'EXECUTE'), 'h4: só o servidor chama ' || r.f);
  END LOOP;
  FOR r IN SELECT t, q FROM unnest(ARRAY['private.brizu_repasses', 'private.brizu_regra_da_contestacao', 'private.brizu_saldo_do_estabelecimento']) AS t,
                          unnest(ARRAY['anon', 'authenticated', 'service_role']) AS q LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege(r.q, r.t, 'SELECT, INSERT, UPDATE, DELETE'), 'h5: ' || r.q || ' em ' || r.t);
  END LOOP;
END $$;

-- 8) a plataforma: todas, com prazo, repasse, tarifa e o que pede uma pessoa
DO $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_anotar_contestacao('dp_j', 1500, true);
  PERFORM public.brizu_anotar_contestacao('dp_j', NULL, false);
  SELECT string_agg(x.contestacao || ':' || x.repasse || ':' || coalesce(x.tarifa_cents::text, '-') || ':' || (x.provas_enviadas_em IS NOT NULL) || ':' || x.pede_pessoa, ',' ORDER BY x.contestacao)
    INTO v FROM public.brizu_plataforma_contestacoes(1000) AS x WHERE x.loja_id = pg_temp.id('loja') AND x.contestacao IN ('dp_c', 'dp_g', 'dp_h', 'dp_j', 'dp_a');
  RESET ROLE;
  PERFORM pg_temp.igual(v, 'dp_a:nao_sai:-:false:false,dp_c:voltou:-:false:false,dp_g:nao_sai:-:false:true,dp_h:saiu:-:false:true,dp_j:saiu:1500:true:false',
    'i1: devolvida antes e reversão pela metade pedem uma pessoa; tarifa e provas não se apagam');
END $$;

-- a tarifa da contestação perdida e depois ganha: a Stripe devolve uma vez, e só muda o que a plataforma vê
DO $$
DECLARE v_livro integer := pg_temp.saldo_do_livro(); v_mov text; v_pag uuid; v_aviso integer; v_tarifa integer;
BEGIN
  SELECT payment_id INTO v_pag FROM public.customer_payment_disputes WHERE stripe_dispute_id = 'dp_c';
  v_mov := pg_temp.movimentos(v_pag);
  FOREACH v_aviso IN ARRAY ARRAY[1500, 1500, 0, 0, 0] LOOP
    SET LOCAL ROLE service_role;
    PERFORM public.brizu_anotar_contestacao('dp_c', v_aviso, false);
    PERFORM public.brizu_anotar_contestacao('dp_c', NULL, false);
    SELECT x.tarifa_cents INTO v_tarifa FROM public.brizu_plataforma_contestacoes(1000) AS x WHERE x.contestacao = 'dp_c';
    RESET ROLE;
    PERFORM pg_temp.igual(v_tarifa::text, v_aviso::text, 'i2: a plataforma vê o saldo da tarifa');
  END LOOP;
  PERFORM pg_temp.fila();
  PERFORM pg_temp.igual(pg_temp.movimentos(v_pag), v_mov, 'i3: a tarifa não move repasse');
  PERFORM pg_temp.igual(pg_temp.saldo_do_livro()::text, v_livro::text, 'i4: nem entra no livro do estabelecimento');
END $$;

-- 9) a conversa do WhatsApp guardada como prova
DO $$
DECLARE v uuid; v_cli uuid; v_conv uuid; v_outra uuid; v_antes timestamptz; n integer;
BEGIN
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Conversa Prova', '61900003397') RETURNING id INTO v_cli;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id) VALUES (pg_temp.id('loja'), '5561900003397', 'Conversa Prova', v_cli) RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name) VALUES (pg_temp.id('loja'), '5561900003398', 'Outra conversa') RETURNING id INTO v_outra;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  SELECT c, pg_temp.id('loja'), 'inbound', 'velha', now() - interval '13 months' FROM unnest(ARRAY[v_conv, v_outra]) AS c;
  PERFORM pg_temp.agenda('n', '2026-10-13 15:00-03');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET client_id = v_cli WHERE id = pg_temp.id('n');
  UPDATE public.whatsapp_conversations SET updated_at = now() - interval '3 days' WHERE id = v_conv;
  SET LOCAL session_replication_role = origin;
  v := pg_temp.paga('n', 2008);
  PERFORM pg_temp.banco('dp_n', v, 'needs_response', 2008);
  SELECT updated_at INTO v_antes FROM public.whatsapp_conversations WHERE id = v_conv;
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_segurar_conversas_contestadas();
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT segurar_ate > now() + interval '120 days' AND segurar_ate < now() + interval '140 days' FROM public.whatsapp_conversations WHERE id = v_conv), 'j1: guardada, com data de fim');
  PERFORM pg_temp.confere((SELECT updated_at = v_antes FROM public.whatsapp_conversations WHERE id = v_conv), 'j2: sem mudar a vez na fila de atendimento');
  PERFORM pg_temp.confere((SELECT segurar_ate IS NULL FROM public.whatsapp_conversations WHERE id = v_outra), 'j3: só a de quem contestou');
  -- o apagamento por prazo (12 meses) respeita
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_apagar_conversas_vencidas(5000);
  RESET ROLE;
  PERFORM pg_temp.igual((SELECT string_agg((SELECT count(*) FROM public.whatsapp_messages m WHERE m.conversation_id = c)::text, ':' ORDER BY o) FROM unnest(ARRAY[v_conv, v_outra]) WITH ORDINALITY AS u(c, o)),
    '1:0', 'j4: a mensagem de 13 meses da contestada fica; a da outra sai');
  -- continua atualizando como sempre quando a conversa muda de verdade
  UPDATE public.whatsapp_conversations SET contact_name = 'Mudou' WHERE id = v_conv;
  PERFORM pg_temp.confere((SELECT updated_at > v_antes FROM public.whatsapp_conversations WHERE id = v_conv), 'j5: o gatilho da fila segue valendo');
  -- encerrada (perdida ou ganha): solta
  PERFORM pg_temp.banco('dp_n', v, 'lost', 2008, 5);
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_segurar_conversas_contestadas();
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT segurar_ate IS NULL FROM public.whatsapp_conversations WHERE id = v_conv), 'j6: encerrou, solta');
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_apagar_conversas_vencidas(5000);
  RESET ROLE;
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.whatsapp_messages WHERE conversation_id = v_conv), '0', 'j7: e o prazo volta a valer');
  -- sem ficha ligada, a plataforma é avisada uma vez
  PERFORM pg_temp.agenda('o', '2026-10-14 15:00-03');
  v := pg_temp.paga('o', 2009);
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET client_id = NULL WHERE id = pg_temp.id('o');
  UPDATE public.customer_payments SET client_id = NULL WHERE id = v;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.banco('dp_o', v, 'needs_response', 2009);
  SET LOCAL ROLE service_role;
  SELECT count(*) INTO n FROM public.brizu_segurar_conversas_contestadas() AS x WHERE x = 'dp_o';
  PERFORM pg_temp.confere(n = 1, 'j8: avisa a contestação sem ficha');
  SELECT count(*) INTO n FROM public.brizu_segurar_conversas_contestadas() AS x WHERE x = 'dp_o';
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'j9: uma vez');
END $$;

-- 10) LGPD: quem contestou baixa os dados e a contestação está lá; a de outra pessoa não aparece
DO $$
DECLARE v_outro uuid := gen_random_uuid(); v_cli uuid; v uuid; v_dados jsonb; v_livre jsonb; v_conta text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_outro, 'prova-perdida-' || v_outro || '@teste.invalid', now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja'), 'Outro Titular', '61900003399', v_outro) RETURNING id INTO v_cli;
  PERFORM pg_temp.agenda('p', '2026-10-15 15:00-03');
  PERFORM pg_temp.agenda('q', '2026-10-16 15:00-03');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET agendado_por = pg_temp.id('conta_cliente') WHERE id = pg_temp.id('p');
  UPDATE public.appointments SET agendado_por = v_outro, client_id = v_cli WHERE id = pg_temp.id('q');
  SET LOCAL session_replication_role = origin;
  v := pg_temp.paga('p', 2010);
  PERFORM pg_temp.banco('dp_p', v, 'needs_response', 2010);
  v := pg_temp.paga('q', 2011);
  PERFORM pg_temp.banco('dp_q', v, 'needs_response', 2011);
  SET LOCAL ROLE service_role;
  v_dados := public.exportar_dados_do_titular(pg_temp.id('conta_cliente'), '203.0.113.9', 'teste/1.0');
  v_livre := public.exportar_dados_do_titular(v_outro, '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_path_exists(v_dados, '$.**.contestacoes[*] ? (@.valor_centavos == 2010 && @.situacao == "aberta")'), 'k1: a contestação de quem baixou está no arquivo');
  PERFORM pg_temp.confere(NOT jsonb_path_exists(v_dados, '$.**.contestacoes[*] ? (@.valor_centavos == 2011)'), 'k2: a de outra pessoa não aparece');
  PERFORM pg_temp.confere(jsonb_path_exists(v_livre, '$.**.contestacoes[*] ? (@.valor_centavos == 2011)')
    AND NOT jsonb_path_exists(v_livre, '$.**.contestacoes[*] ? (@.valor_centavos == 2010)'), 'k3: e o contrário também');
  PERFORM pg_temp.confere(v_dados::text NOT LIKE '%dp_p%' AND v_dados::text NOT LIKE '%needs_response%', 'k4: sem código da Stripe');
  PERFORM pg_temp.confere(v_dados::text LIKE '%Pagamentos online que você contestou%', 'k5: com a explicação da seção');
  SELECT a.metadata -> 'contagens' ->> 'contestacoes' INTO v_conta FROM public.platform_audit_log AS a
   WHERE a.action = 'lgpd.exportacao_dados' AND a.actor_id = v_outro;
  PERFORM pg_temp.igual(v_conta, '1', 'k6: e contada no registro do pedido');
END $$;

ROLLBACK;
