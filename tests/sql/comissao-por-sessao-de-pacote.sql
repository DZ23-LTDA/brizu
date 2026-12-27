-- Comissão por sessão de pacote (migração 20261124003179), no banco EM VIGOR, pelas rotinas de verdade:
-- brizu_agendar_com_pacote reserva, complete_appointment_with_consumption conclui.
--   1) CONTRAPROVA: sem o gatilho (o defeito antigo), concluir não gera comissão nenhuma;
--   2) R$ 200 em 4 sessões com 40%: R$ 20,00 em cada e nenhuma receita nova;
--   3) R$ 100 em 3 sessões: bases 33,33, 33,33 e 33,34. A taxa do serviço vence a do profissional;
--   4) reserva cancelada no meio não repete número;
--   5) desfazer cancela a pendente e devolve o número; concluir de novo reaproveita a mesma linha;
--   6) a paga continua paga, marcada; concluir de novo tira a marca e não cria outra;
--   7) sem comissão: cortesia, falta, regra desligada e taxa zero. A sessão desligada conta no número;
--   8) devolução do pacote depois da sessão não tira a comissão;
--   9) reserva da Sofia dá o mesmo resultado (evento gravado pelo servidor);
--  10) a chave: dona e sócia mudam; gerente, recepção, profissional, outra dona e anon não; a API não grava a coluna;
--  11) a lista mostra a origem para a dona e para o profissional, sem o nome do cliente;
--  12) a sessão guarda quem atendeu mesmo sem comissão, e nunca alguém de outro estabelecimento. O valor de cada sessão
--      é o da comissão, a soma dá o preço pago, e a API não chama a conta.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE relogio (n integer NOT NULL) ON COMMIT DROP;
INSERT INTO relogio VALUES (0);
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    CASE _nome WHEN 'servidor' THEN '{"role":"service_role"}' WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text END, true)
$f$;
CREATE FUNCTION pg_temp.vender(_nome text, _sessoes integer, _pago integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_pacote uuid; v_cp uuid;
BEGIN
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  SELECT pg_temp.id('loja'), 'Pacote ' || _nome, _sessoes, array_agg(s.id) FROM public.services s
   WHERE s.shop_id = pg_temp.id('loja') AND s.active RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, price_paid_cents)
  VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), v_pacote, _sessoes, _pago) RETURNING id INTO v_cp;
  INSERT INTO ids VALUES (_nome, v_cp);
END $f$;
-- cada reserva numa hora própria, pela rotina da equipe
CREATE FUNCTION pg_temp.reservar(_nome text, _pacote text, _servico text DEFAULT 'corte') RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v_inicio timestamptz;
BEGIN
  UPDATE relogio SET n = n + 1;
  v_inicio := date_trunc('day', now()) + interval '3 days' + (SELECT n FROM relogio) * interval '1 hour';
  PERFORM pg_temp.sou('dona');
  r := public.brizu_agendar_com_pacote(pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(_servico), pg_temp.id('cliente'),
         v_inicio, v_inicio + interval '30 minutes', pg_temp.id(_pacote), true, true);
  IF NOT (r ->> 'ok')::boolean THEN RAISE EXCEPTION 'FALHOU: a reserva % foi recusada: %', _nome, r; END IF;
  INSERT INTO ids VALUES (_nome, (r ->> 'appointment_id')::uuid);
END $f$;
CREATE FUNCTION pg_temp.concluir(_nome text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sou('servidor');
  PERFORM public.complete_appointment_with_consumption(pg_temp.id(_nome), pg_temp.id('dona'));
END $f$;
-- nenhuma tela desfaz conclusão hoje; o servidor consegue, e o gatilho tem de acompanhar
CREATE FUNCTION pg_temp.status(_nome text, _status text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sou('servidor');
  UPDATE public.appointments SET status = _status::public.appointment_status WHERE id = pg_temp.id(_nome);
END $f$;
-- "situação sessão base taxa valor marca" ou "nada"
CREATE FUNCTION pg_temp.comissao(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce((SELECT concat_ws(' ', c.status, c.sessao_do_pacote, c.base_centavos, trim_scale(c.percentual),
                                    trim_scale(c.amount), CASE WHEN c.desfeita_em IS NOT NULL THEN 'desfeita' END)
                     FROM public.commissions c WHERE c.appointment_id = pg_temp.id(_nome)), 'nada')
$f$;
CREATE FUNCTION pg_temp.quem(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce((SELECT coalesce(pr.name, 'ninguém') FROM private.sessoes_atendidas_do_pacote s
                     LEFT JOIN public.professionals pr ON pr.id = s.professional_id
                    WHERE s.appointment_id = pg_temp.id(_nome)), 'sem sessão')
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE n text; v uuid; v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','gerente','recepcao','ana_conta','dona_b'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-sessao-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Sessão B', 'prova-sessao-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, bookings_enabled)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Sessão A', 'prova-sessao-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo', true) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana_conta'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active, commission_pct)
  VALUES (v_loja, 'Ana', pg_temp.id('ana_conta'), true, 40) RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  FOREACH n IN ARRAY ARRAY['corte', 'barba', 'zero'] LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active, commission_pct)
    VALUES (v_loja, n, 80, 30, true, CASE n WHEN 'barba' THEN 10 WHEN 'zero' THEN 0 END) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
    INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, pg_temp.id('ana'), v);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Sigilosa', '11955550000') RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.professionals (shop_id, name, active, commission_pct)
  SELECT s.id, 'De B', true, 40 FROM public.shops s WHERE s.owner_id = pg_temp.id('dona_b') RETURNING id INTO v;
  INSERT INTO ids VALUES ('de_b', v);
  SET LOCAL session_replication_role = origin;
END $monta$;

DO $prova$
DECLARE i integer; v_receitas bigint; v_linha uuid;
BEGIN
  -- 1) contraprova: sem o gatilho, zero comissão
  PERFORM pg_temp.vender('antigo', 4, 20000);
  PERFORM pg_temp.reservar('antes', 'antigo');
  ALTER TABLE public.appointments DISABLE TRIGGER zz_comissao_da_sessao_de_pacote;
  PERFORM pg_temp.concluir('antes');
  ALTER TABLE public.appointments ENABLE TRIGGER zz_comissao_da_sessao_de_pacote;
  PERFORM pg_temp.igual('1) sem o gatilho', pg_temp.comissao('antes'), 'nada');

  -- 2) o exemplo da dona
  SELECT count(*) INTO v_receitas FROM public.finance_entries WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.vender('p200', 4, 20000);
  FOR i IN 1..4 LOOP
    PERFORM pg_temp.reservar('a' || i, 'p200');
    PERFORM pg_temp.concluir('a' || i);
    PERFORM pg_temp.igual('2) sessão ' || i, pg_temp.comissao('a' || i), format('pending %s 5000 40 20', i));
  END LOOP;
  PERFORM pg_temp.igual('2) receitas', (SELECT count(*)::text FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')), v_receitas::text);

  -- 3) centavos e taxa do serviço
  PERFORM pg_temp.vender('p100', 3, 10000);
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.reservar('b' || i, 'p100', CASE i WHEN 2 THEN 'barba' ELSE 'corte' END);
    PERFORM pg_temp.concluir('b' || i);
  END LOOP;
  PERFORM pg_temp.igual('3) primeira', pg_temp.comissao('b1'), 'pending 1 3333 40 13.33');
  PERFORM pg_temp.igual('3) taxa do serviço', pg_temp.comissao('b2'), 'pending 2 3333 10 3.33');
  PERFORM pg_temp.igual('3) última', pg_temp.comissao('b3'), 'pending 3 3334 40 13.34');

  -- 4) o número da reserva se repetiria: a 1ª é cancelada e a nova reserva entra no lugar
  PERFORM pg_temp.vender('p4', 3, 30000);
  PERFORM pg_temp.reservar('c1', 'p4'); PERFORM pg_temp.reservar('c2', 'p4');
  PERFORM pg_temp.sou('dona');
  PERFORM public.cancel_appointment(pg_temp.id('c1'), 'prova');
  PERFORM pg_temp.reservar('c3', 'p4'); PERFORM pg_temp.reservar('c4', 'p4');
  PERFORM pg_temp.concluir('c4'); PERFORM pg_temp.concluir('c2'); PERFORM pg_temp.concluir('c3');
  PERFORM pg_temp.igual('4) números', concat_ws(',', pg_temp.comissao('c1'), pg_temp.comissao('c4'), pg_temp.comissao('c2'), pg_temp.comissao('c3')),
    'nada,pending 1 10000 40 40,pending 2 10000 40 40,pending 3 10000 40 40');

  -- 5) desfazer a pendente, duas vezes, e concluir de novo
  SELECT id INTO v_linha FROM public.commissions WHERE appointment_id = pg_temp.id('c4');
  PERFORM pg_temp.status('c4', 'confirmed');
  PERFORM pg_temp.status('c4', 'pending');
  PERFORM pg_temp.igual('5) desfeita', pg_temp.comissao('c4'), 'canceled 1 10000 40 40');
  PERFORM pg_temp.igual('5) número devolvido', (SELECT count(*)::text FROM private.sessoes_atendidas_do_pacote WHERE client_package_id = pg_temp.id('p4')), '2');
  PERFORM pg_temp.status('c4', 'completed');
  PERFORM pg_temp.igual('5) de novo', pg_temp.comissao('c4'), 'pending 1 10000 40 40');
  PERFORM pg_temp.igual('5) mesma linha', (SELECT id::text FROM public.commissions WHERE appointment_id = pg_temp.id('c4')), v_linha::text);

  -- 6) a paga
  UPDATE public.commissions SET status = 'paid', paid_at = now() WHERE appointment_id = pg_temp.id('c2');
  PERFORM pg_temp.status('c2', 'confirmed');
  PERFORM pg_temp.igual('6) paga e desfeita', pg_temp.comissao('c2'), 'paid 2 10000 40 40 desfeita');
  PERFORM pg_temp.status('c2', 'completed');
  PERFORM pg_temp.igual('6) concluída de novo', pg_temp.comissao('c2'), 'paid 2 10000 40 40');
  PERFORM pg_temp.status('c2', 'no_show');
  PERFORM pg_temp.igual('6) virou falta', pg_temp.comissao('c2'), 'paid 2 10000 40 40 desfeita');

  -- pacote vencido não recebe a sessão de volta: o número é de sessão ATENDIDA, então a desfeita não segura o dela,
  -- e as comissões que valem nunca passam do preço
  PERFORM pg_temp.vender('vence', 2, 10001);
  PERFORM pg_temp.reservar('g1', 'vence'); PERFORM pg_temp.reservar('g2', 'vence');
  PERFORM pg_temp.concluir('g1'); PERFORM pg_temp.status('g1', 'confirmed');
  UPDATE public.client_packages SET expires_at = now() - interval '1 day' WHERE id = pg_temp.id('vence');
  PERFORM pg_temp.sou('dona');
  PERFORM public.cancel_appointment(pg_temp.id('g1'), 'prova');
  PERFORM pg_temp.igual('5) vencido: sessão não volta', (SELECT detalhes ->> 'devolvida' FROM public.appointment_status_history
    WHERE appointment_id = pg_temp.id('g1') AND evento = 'pacote_estorno'), 'false');
  PERFORM pg_temp.concluir('g2');
  PERFORM pg_temp.igual('5) vencido', pg_temp.comissao('g1') || ',' || pg_temp.comissao('g2'), 'canceled 1 5000 40 20,pending 1 5000 40 20');

  -- 7) o que não gera
  PERFORM pg_temp.vender('cortesia', 2, 0);
  PERFORM pg_temp.reservar('d1', 'cortesia'); PERFORM pg_temp.concluir('d1');
  PERFORM pg_temp.igual('7) cortesia', pg_temp.comissao('d1'), 'nada');
  PERFORM pg_temp.vender('p7', 4, 10001);
  PERFORM pg_temp.reservar('e0', 'p7'); PERFORM pg_temp.status('e0', 'no_show');
  PERFORM pg_temp.igual('7) falta', pg_temp.comissao('e0'), 'nada');
  PERFORM pg_temp.reservar('e1', 'p7', 'zero'); PERFORM pg_temp.concluir('e1');
  PERFORM pg_temp.igual('7) taxa zero no serviço', pg_temp.comissao('e1'), 'nada');
  UPDATE public.shops SET comissao_em_pacote = false WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.reservar('e2', 'p7'); PERFORM pg_temp.concluir('e2');
  PERFORM pg_temp.igual('7) desligada', pg_temp.comissao('e2'), 'nada');
  PERFORM pg_temp.igual('7) desligar não altera o passado', pg_temp.comissao('a1'), 'pending 1 5000 40 20');
  UPDATE public.shops SET comissao_em_pacote = true WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.reservar('e3', 'p7'); PERFORM pg_temp.concluir('e3');
  PERFORM pg_temp.igual('7) religada, com o número certo', pg_temp.comissao('e3'), 'pending 3 2500 40 10');

  -- 8) o pacote é cancelado depois
  UPDATE public.client_packages SET status = 'canceled' WHERE id = pg_temp.id('p7');
  PERFORM pg_temp.igual('8) pacote cancelado', pg_temp.comissao('e3'), 'pending 3 2500 40 10');

  -- 9) a ligação gravada pela Sofia é a mesma; sem ela não há pacote e não há comissão
  PERFORM pg_temp.vender('p9', 2, 5000);
  PERFORM pg_temp.reservar('f1', 'p9'); PERFORM pg_temp.reservar('f2', 'p9');
  UPDATE public.appointment_status_history SET origem = 'sofia', feito_por = NULL
   WHERE appointment_id = pg_temp.id('f1') AND evento = 'pacote';
  DELETE FROM public.appointment_status_history WHERE appointment_id = pg_temp.id('f2') AND evento = 'pacote';
  PERFORM pg_temp.concluir('f1'); PERFORM pg_temp.concluir('f2');
  PERFORM pg_temp.igual('9) Sofia', pg_temp.comissao('f1') || ',' || pg_temp.comissao('f2'), 'pending 1 2500 40 10,nada');

  -- 12) quem atendeu, com e sem comissão; a desfeita não segura ninguém
  PERFORM pg_temp.igual('12) quem atendeu', concat_ws(',', pg_temp.quem('a1'), pg_temp.quem('d1'), pg_temp.quem('e1'), pg_temp.quem('e2'),
    pg_temp.quem('e0'), pg_temp.quem('c2')), 'Ana,Ana,Ana,Ana,sem sessão,sem sessão');
  PERFORM pg_temp.vender('p12', 3, 10000);
  PERFORM private.brizu_numerar_sessao_do_pacote(pg_temp.id('p12'), NULL, pg_temp.id('de_b'));
  PERFORM pg_temp.igual('12) de outro estabelecimento', (SELECT count(*) || ' ' || count(s.professional_id)
    FROM private.sessoes_atendidas_do_pacote s WHERE s.client_package_id = pg_temp.id('p12')), '1 0');
  PERFORM pg_temp.igual('12) valores', (SELECT string_agg(private.brizu_valor_da_sessao(pg_temp.id('p12'), n)::text, ' ' ORDER BY n)
    FROM generate_series(1, 3) n), '3333 3333 3334');
  PERFORM pg_temp.igual('12) a comissão usa o mesmo valor', (SELECT count(*)::text FROM public.commissions c
    WHERE c.shop_id = pg_temp.id('loja') AND c.sessao_do_pacote IS NOT NULL
      AND c.base_centavos IS DISTINCT FROM private.brizu_valor_da_sessao(c.client_package_id, c.sessao_do_pacote)), '0');
  PERFORM pg_temp.igual('12) a API não chama', (SELECT count(*)::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel
    WHERE has_function_privilege(papel, 'private.brizu_valor_da_sessao(uuid,integer)', 'EXECUTE')
       OR has_function_privilege(papel, 'private.brizu_numerar_sessao_do_pacote(uuid,uuid,uuid)', 'EXECUTE')), '0');
END $prova$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $papeis$
DECLARE n text; r jsonb; v_item jsonb;
BEGIN
  -- 10) a chave
  FOREACH n IN ARRAY ARRAY['gerente', 'recepcao', 'ana_conta', 'dona_b'] LOOP
    PERFORM pg_temp.sou(n);
    BEGIN
      PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), false);
      RAISE EXCEPTION 'FALHOU: % mudou a chave', n USING ERRCODE = 'P0002';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  FOREACH n IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.sou(n);
    PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), false);
    PERFORM pg_temp.igual('10) desligada por ' || n, (SELECT comissao_em_pacote::text FROM public.shops WHERE id = pg_temp.id('loja')), 'false');
    PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), true);
    PERFORM pg_temp.igual('10) ligada por ' || n, (SELECT comissao_em_pacote::text FROM public.shops WHERE id = pg_temp.id('loja')), 'true');
  END LOOP;
  BEGIN
    UPDATE public.shops SET comissao_em_pacote = false WHERE id = pg_temp.id('loja');
    RAISE EXCEPTION 'FALHOU: a API gravou a coluna direto' USING ERRCODE = 'P0002';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 11) a origem na lista
  PERFORM pg_temp.sou('dona');
  r := public.brizu_comissoes_lista(pg_temp.id('loja'), pg_temp.id('ana'), 'paid');
  PERFORM pg_temp.igual('11) paga desfeita', r #>> '{itens,0,desfeita}', 'true');
  PERFORM pg_temp.sou('ana_conta');
  r := public.brizu_comissoes_lista(pg_temp.id('loja'), NULL, 'pending', NULL, NULL, 100);
  SELECT i INTO v_item FROM jsonb_array_elements(r -> 'itens') i WHERE i ->> 'atendimento' = pg_temp.id('a2')::text;
  PERFORM pg_temp.igual('11) origem', (v_item -> 'pacote')::text,
    '{"nome": "Pacote p200", "sessao": 2, "sessoes": 4, "percentual": 40, "base_centavos": 5000}');
  IF r::text LIKE '%Sigilosa%' THEN RAISE EXCEPTION 'FALHOU: a lista mostra o cliente'; END IF;
END $papeis$;

SET LOCAL ROLE anon;
SELECT pg_temp.sou('anon');
DO $anon$
BEGIN
  PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), false);
  RAISE EXCEPTION 'FALHOU: anon chamou a chave' USING ERRCODE = 'P0002';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $anon$;

ROLLBACK;
