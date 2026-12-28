-- Devolver ao cliente o valor de um pacote (migração 20261124003519), no banco EM VIGOR:
--   1) a conta: pago menos as sessões usadas ao preço da sessão; sessão de horário cancelado que não voltou não conta;
--   2) quem alcança o quê: devolve só a dona e a sócia; a gestão lê o que voltou, sem a conta; o resto não vê;
--   3) horário em aberto com o pacote segura; caixa fechado, forma diferente, valor acima e outro valor sem motivo recusam, e nada muda;
--   4) devolver cancela o pacote, lança uma saída só no livro e não mexe na receita; o mesmo pedido de novo não devolve outra vez;
--   5) desfazer: o pacote só volta ao que era sem outra devolução de pé; o que já estava cancelado continua cancelado;
--   6) o cliente lê quanto voltou; o motivo some com a ficha dele; cortesia não tem o que devolver.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql AS $f$ SELECT i.id FROM ids i WHERE i.nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _era text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _era THEN RAISE EXCEPTION '%: veio %, era para ser %', _o_que, _veio, _era; END IF;
END $f$;
-- roda como a pessoa (ou o servidor) e devolve o texto, ou o erro
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE _quem WHEN 'servidor' THEN '{"role":"service_role"}' WHEN 'visitante' THEN '{"role":"anon"}'
    ELSE json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text END, true);
  EXECUTE 'SET LOCAL ROLE ' || CASE _quem WHEN 'servidor' THEN 'service_role' WHEN 'visitante' THEN 'anon' ELSE 'authenticated' END;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO ' || SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- vende como a dona e põe as sessões usadas
CREATE FUNCTION pg_temp.vende(_nome text, _sessoes integer, _preco integer, _usadas integer, _formas text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_modelo uuid; v uuid;
BEGIN
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, validity_days, active, service_ids)
  VALUES (pg_temp.id('loja'), 'Pacote ' || _nome, _sessoes, _preco, 90, true, ARRAY[pg_temp.id('servico')]) RETURNING id INTO v_modelo;
  v := pg_temp.como('dona', format('SELECT r.client_package_id::text FROM public.brizu_vender_pacote(%L, %L, %L, %L, %L, NULL, %L) r',
    pg_temp.id('loja'), pg_temp.id('cliente'), v_modelo, CASE WHEN _formas LIKE '{%' THEN NULL ELSE _formas END, gen_random_uuid(),
    CASE WHEN _formas LIKE '{%' THEN _formas END))::uuid;
  UPDATE public.client_packages SET sessions_used = _usadas WHERE id = v;
  INSERT INTO ids VALUES (_nome, v);
END $f$;
CREATE FUNCTION pg_temp.conta(_pacote text, _campo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como('dona', format('SELECT public.brizu_devolucoes_do_pacote(%L) -> ''conta'' ->> %L', pg_temp.id(_pacote), _campo)) $f$;
CREATE FUNCTION pg_temp.devolve(_quem text, _pacote text, _valor integer, _forma text, _motivo text, _chave uuid, _ciente boolean DEFAULT false)
    RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT concat_ws('':'', r ->> ''ok'', r ->> ''code'', r ->> ''repetida'')
    FROM public.brizu_devolver_do_pacote(%L, %L, %L, %L, %L, %L) r', pg_temp.id(_pacote), _valor, _forma, _motivo, _chave, _ciente)) $f$;
CREATE FUNCTION pg_temp.situacao(_pacote text) RETURNS text LANGUAGE sql AS $f$
  SELECT cp.status || ':' || coalesce((SELECT sum(d.amount_cents) FROM public.finance_entries d
           JOIN public.finance_entries f ON f.id = d.devolve_receita_id WHERE f.client_package_id = cp.id), 0)
    FROM public.client_packages cp WHERE cp.id = pg_temp.id(_pacote) $f$;
-- um horário marcado com o pacote, como brizu_agendar_com_pacote deixa
CREATE FUNCTION pg_temp.marca(_nome text, _pacote text, _status text, _quando interval) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('ficha'), pg_temp.id('servico'), now() + _quando, now() + _quando + interval '30 minutes', 0, _status::public.appointment_status)
  RETURNING id INTO v;
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (v, pg_temp.id('loja'), 'pacote', 'confirmed', 'confirmed', 'equipe', jsonb_build_object('client_package_id', pg_temp.id(_pacote)));
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v);
END $f$;

DO $$
DECLARE q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'administradora', 'gerente', 'recepcao', 'profissional', 'pessoa', 'estranho'] LOOP
    v := gen_random_uuid();
    INSERT INTO ids VALUES (q, v);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-devolve-pacote-' || v || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES ('{barbearia}', pg_temp.id('dona'), 'Prova devolver pacote', 'prova-devolve-pacote-' || pg_temp.id('dona'), now() + interval '30 days', 'America/Sao_Paulo')
  RETURNING id INTO v;
  INSERT INTO ids VALUES ('loja', v);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v, pg_temp.id('dona'), 'owner'), (v, pg_temp.id('socia'), 'owner'), (v, pg_temp.id('administradora'), 'admin'),
    (v, pg_temp.id('gerente'), 'manager'), (v, pg_temp.id('recepcao'), 'reception'), (v, pg_temp.id('profissional'), 'professional');
  INSERT INTO public.professionals (shop_id, name) VALUES (v, 'Ficha da prova') RETURNING id INTO v;
  INSERT INTO ids VALUES ('ficha', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja'), 'Corte', 50, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('servico', v);
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (pg_temp.id('loja'), 'Cliente da prova', '61900003519', pg_temp.id('pessoa')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.vende('dez', 10, 10000, 3, 'pix');
  PERFORM pg_temp.vende('tres', 3, 10000, 2, 'pix');
  PERFORM pg_temp.vende('todas', 3, 10000, 3, 'pix');
  PERFORM pg_temp.vende('dividido', 4, 20000, 0, '{"pix": 15000, "credit": 5000}');
  PERFORM pg_temp.vende('cortesia', 1, 0, 0, 'pix');
END $$;

-- 1) a conta
DO $$
BEGIN
  PERFORM pg_temp.igual('1) dez, três usadas', pg_temp.conta('dez', 'sugerido_cents'), '7000');
  PERFORM pg_temp.igual('1) três, duas usadas', pg_temp.conta('tres', 'sugerido_cents'), '3334');
  PERFORM pg_temp.igual('1) todas usadas: nada sugerido', pg_temp.conta('todas', 'sugerido_cents'), '0');
  PERFORM pg_temp.igual('1) mas dá para devolver, com motivo', pg_temp.conta('todas', 'saldo_cents'), '10000');
  PERFORM pg_temp.igual('1) a forma de maior valor vem primeiro', pg_temp.como('dona', format(
    'SELECT public.brizu_devolucoes_do_pacote(%L) #>> ''{conta,formas,0,forma}''', pg_temp.id('dividido'))), 'pix');
  -- cancelado depois de o pacote vencer: a sessão não voltou ao pacote, mas ninguém a usou
  PERFORM pg_temp.marca('vencido', 'tres', 'canceled', interval '1 day');
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, motivo, detalhes)
  VALUES (pg_temp.id('vencido'), pg_temp.id('loja'), 'pacote_estorno', 'confirmed', 'canceled', 'sistema', 'PACOTE_VENCIDO',
          jsonb_build_object('client_package_id', pg_temp.id('tres'), 'devolvida', false));
  PERFORM pg_temp.igual('1) sessão que ninguém usou não conta', pg_temp.conta('tres', 'usadas') || ':' || pg_temp.conta('tres', 'sugerido_cents'), '1:6667');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id('vencido');
  PERFORM pg_temp.igual('1) reaberto e atendido, conta', pg_temp.conta('tres', 'usadas'), '2');
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('vencido');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.marca('faltou', 'dez', 'no_show', interval '-1 day');
  PERFORM pg_temp.igual('1) a falta aparece, e conta como usada', pg_temp.conta('dez', 'faltas') || ':' || pg_temp.conta('dez', 'usadas'), '1:3');
END $$;

-- 2) quem alcança o quê
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.igual('2) a tabela fechada para ' || r, has_table_privilege(r, 'private.brizu_devolucoes_do_pacote', 'SELECT, INSERT, UPDATE, DELETE')::text, 'false');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['administradora', 'gerente', 'recepcao', 'profissional', 'pessoa', 'estranho', 'visitante', 'servidor'] LOOP
    PERFORM pg_temp.igual('2) não devolve: ' || q, pg_temp.devolve(q, 'dez', 7000, 'pix', 'tentativa', gen_random_uuid()), 'ERRO 42501');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['recepcao', 'profissional', 'pessoa', 'estranho', 'visitante', 'servidor'] LOOP
    PERFORM pg_temp.igual('2) não lê: ' || q, pg_temp.como(q, format('SELECT public.brizu_devolucoes_do_pacote(%L)::text', pg_temp.id('dez'))), 'ERRO 42501');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['administradora', 'gerente'] LOOP
    PERFORM pg_temp.igual('2) lê sem a conta: ' || q, pg_temp.como(q, format(
      'SELECT concat_ws('':'', r ->> ''pode_devolver'', r ->> ''conta'', r ->> ''horarios'') FROM public.brizu_devolucoes_do_pacote(%L) r', pg_temp.id('dez'))), 'false:[]');
  END LOOP;
  PERFORM pg_temp.igual('2) nada mudou', pg_temp.situacao('dez'), 'active:0');
END $$;

-- 3) o que segura
DO $$
BEGIN
  PERFORM pg_temp.marca('aberto', 'dez', 'confirmed', interval '2 days');
  PERFORM pg_temp.igual('3) horário em aberto', pg_temp.devolve('dona', 'dez', 7000, 'pix', NULL, gen_random_uuid()), 'false:HORARIO_MARCADO');
  PERFORM pg_temp.igual('3) e a tela diz qual', pg_temp.como('dona', format(
    'SELECT public.brizu_devolucoes_do_pacote(%L) #>> ''{horarios,0,id}''', pg_temp.id('dez'))), pg_temp.id('aberto')::text);
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('aberto');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('3) outro valor sem motivo', pg_temp.devolve('dona', 'dez', 8000, 'pix', '  ', gen_random_uuid()), 'false:MOTIVO_OBRIGATORIO');
  PERFORM pg_temp.igual('3) mais do que foi pago', pg_temp.devolve('dona', 'dez', 10001, 'pix', 'cortesia', gen_random_uuid()), 'false:ACIMA_DO_SALDO');
  PERFORM pg_temp.igual('3) zero', pg_temp.devolve('dona', 'dez', 0, 'pix', 'cortesia', gen_random_uuid()), 'false:VALOR_INVALIDO');
  PERFORM pg_temp.igual('3) forma em que não entrou', pg_temp.devolve('dona', 'dez', 7000, 'credit', NULL, gen_random_uuid()), 'false:FORMA_DIFERENTE');
  PERFORM pg_temp.igual('3) dinheiro com o caixa fechado', pg_temp.devolve('dona', 'dez', 7000, 'cash', NULL, gen_random_uuid(), true), 'false:CAIXA_FECHADO');
  PERFORM pg_temp.igual('3) sem receita', pg_temp.devolve('dona', 'cortesia', 100, 'pix', 'cortesia', gen_random_uuid()), 'false:SEM_RECEITA');
  PERFORM pg_temp.igual('3) nenhuma recusa mexeu', pg_temp.situacao('dez'), 'active:0');
END $$;

-- 4) devolver
DO $$
DECLARE c uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.igual('4) o sugerido, sem motivo', pg_temp.devolve('dona', 'dez', 7000, 'pix', NULL, c), 'true:false');
  PERFORM pg_temp.igual('4) cancelou e saiu do livro', pg_temp.situacao('dez'), 'canceled:7000');
  PERFORM pg_temp.igual('4) o mesmo pedido de novo', pg_temp.devolve('dona', 'dez', 7000, 'pix', NULL, c), 'true:true');
  PERFORM pg_temp.igual('4) não devolveu outra vez', pg_temp.situacao('dez'), 'canceled:7000');
  PERFORM pg_temp.igual('4) a mesma chave com outro valor', pg_temp.devolve('dona', 'dez', 100, 'pix', 'outro', c), 'false:CHAVE_DE_OUTRO_PEDIDO');
  PERFORM pg_temp.igual('4) a receita é a da venda', (SELECT f.amount_cents || ':' || f.payment_method FROM public.finance_entries f
    WHERE f.client_package_id = pg_temp.id('dez') AND f.kind = 'income'), '10000:pix');
  PERFORM pg_temp.igual('4) a conta agora', pg_temp.conta('dez', 'devolvido_cents') || ':' || pg_temp.conta('dez', 'sugerido_cents') || ':' || pg_temp.conta('dez', 'saldo_cents'), '7000:0:3000');
  PERFORM pg_temp.igual('4) o pacote não gasta mais sessão', pg_temp.como('servidor', format('SELECT r.ok || '':'' || r.error FROM public.consume_package_session(%L) r', pg_temp.id('dez'))), 'false:not_active');
  PERFORM pg_temp.igual('4) a sócia dá o resto, com motivo', pg_temp.devolve('socia', 'dez', 3000, 'pix', 'cliente insatisfeito', gen_random_uuid()), 'true:false');
  PERFORM pg_temp.igual('4) e acabou', pg_temp.situacao('dez') || ':' || pg_temp.conta('dez', 'saldo_cents'), 'canceled:10000:0');
  PERFORM pg_temp.igual('4) em duas formas, por uma delas', pg_temp.devolve('dona', 'dividido', 20000, 'pix', NULL, gen_random_uuid()), 'false:FORMA_DIFERENTE');
  PERFORM pg_temp.igual('4) ciente, sai', pg_temp.devolve('dona', 'dividido', 20000, 'pix', NULL, gen_random_uuid(), true), 'true:false');
END $$;

-- 5) desfazer
DO $$
DECLARE c uuid := gen_random_uuid(); d uuid := gen_random_uuid(); e uuid := gen_random_uuid(); g uuid := gen_random_uuid();
  s text := 'SELECT public.brizu_desfazer_devolucao(%L) ->> ''ok''';
  -- a chamada direta à tabela, sem passar pela tela
  direto text := format('UPDATE public.client_packages SET status = %%L WHERE id = %L RETURNING status', pg_temp.id('tres'));
BEGIN
  PERFORM pg_temp.devolve('dona', 'tres', 6667, 'pix', NULL, c);
  PERFORM pg_temp.devolve('dona', 'tres', 1000, 'pix', 'mais um pouco', d);
  PERFORM pg_temp.igual('5) a gerente não desfaz', pg_temp.como('gerente', format(s, c)), 'ERRO 42501');
  PERFORM pg_temp.igual('5) desfaz a primeira', pg_temp.como('dona', format(s, c)), 'true');
  PERFORM pg_temp.igual('5) com a outra de pé, segue cancelado', pg_temp.situacao('tres'), 'canceled:1000');
  PERFORM pg_temp.igual('5) desfaz a última', pg_temp.como('dona', format(s, d)), 'true');
  PERFORM pg_temp.igual('5) volta ao que era', pg_temp.situacao('tres'), 'active:0');
  -- devolver, cancelar de novo direto na tabela (duas vezes) e desfazer: estava ativo antes, volta a ativo
  PERFORM pg_temp.devolve('dona', 'tres', 6667, 'pix', NULL, g);
  PERFORM pg_temp.igual('5) cancelar o cancelado não muda nada', pg_temp.como('gerente', format(direto, 'canceled')), 'canceled');
  PERFORM pg_temp.igual('5) nem na segunda vez', pg_temp.como('gerente', format(direto, 'canceled')), 'canceled');
  PERFORM pg_temp.igual('5) o banco guarda como estava antes', (SELECT x.status_antes::text FROM private.brizu_devolucoes_do_pacote x WHERE x.devolucao_id = g), 'active');
  PERFORM pg_temp.igual('5) ATAQUE: reativar direto, com o valor devolvido', pg_temp.como('dona', format(direto, 'active')), 'ERRO 42501');
  PERFORM pg_temp.igual('5) segue cancelado e devolvido', pg_temp.situacao('tres'), 'canceled:6667');
  PERFORM pg_temp.como('dona', format(s, g));
  PERFORM pg_temp.igual('5) desfeita, volta a ativo', pg_temp.situacao('tres'), 'active:0');
  -- a gestão cancelou por conta própria; a devolução veio depois, e alguém cancelou de novo
  UPDATE public.client_packages SET status = 'canceled' WHERE id = pg_temp.id('tres');
  PERFORM pg_temp.devolve('dona', 'tres', 6667, 'pix', NULL, e);
  PERFORM pg_temp.como('gerente', format(direto, 'canceled'));
  PERFORM pg_temp.como('dona', format(s, e));
  PERFORM pg_temp.igual('5) o cancelado antes continua cancelado', pg_temp.situacao('tres'), 'canceled:0');
  PERFORM pg_temp.igual('5) o rastro fica', (SELECT count(*)::text FROM private.brizu_devolucoes_do_pacote WHERE client_package_id = pg_temp.id('tres')), '4');
END $$;

-- 6) o cliente
DO $$
BEGIN
  PERFORM pg_temp.igual('6) Meus pacotes', pg_temp.como('pessoa', format('SELECT p.status || '':'' || p.devolvido_cents FROM public.brizu_meus_pacotes() p WHERE p.id = %L', pg_temp.id('dividido'))), 'canceled:20000');
  PERFORM pg_temp.igual('6) quem não teve, zero', pg_temp.como('pessoa', format('SELECT p.devolvido_cents::text FROM public.brizu_meus_pacotes() p WHERE p.id = %L', pg_temp.id('todas'))), '0');
  UPDATE public.clients SET anonimizada_em = now() WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.igual('6) o motivo some com a ficha', (SELECT count(*)::text FROM private.brizu_devolucoes_de_balcao WHERE shop_id = pg_temp.id('loja') AND motivo IS NOT NULL), '0');
END $$;

SELECT 'ok: devolver o pacote' AS resultado;
ROLLBACK;
