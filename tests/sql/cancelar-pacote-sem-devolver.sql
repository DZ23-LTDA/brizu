-- Cancelar um pacote vendido sem devolver (migração 20261124003583), no banco EM VIGOR:
--   1) quem alcança o quê: pago, só dona e sócia; sem valor, a gestão; ninguém grava o status direto nem alcança a tabela;
--   2) o que segura: motivo, horário em aberto, esgotado, já cancelado, plano suspenso. Nenhuma recusa muda nada;
--   3) cancelar grava quem, quando e por quê, e não mexe em receita, comissão nem pontos; plano vencido cancela;
--   4) nenhuma sessão volta para pacote cancelado;
--   5) devolver depois continua possível, e desfazer a devolução não reativa o pacote;
--   6) o cliente vê a data e nunca o motivo; o motivo some com a ficha e não entra em ficha já anonimizada.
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
    v := 'ERRO ' || SQLSTATE || CASE WHEN SQLERRM = 'shop_is_read_only' THEN ' plano' ELSE '' END;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- vende como a dona e põe as sessões usadas
CREATE FUNCTION pg_temp.vende(_nome text, _cliente text, _preco integer, _usadas integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_modelo uuid; v uuid;
BEGIN
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, validity_days, active, service_ids)
  VALUES (pg_temp.id('loja'), 'Pacote ' || _nome, 4, _preco, 90, true, ARRAY[pg_temp.id('servico')]) RETURNING id INTO v_modelo;
  v := pg_temp.como('dona', format('SELECT r.client_package_id::text FROM public.brizu_vender_pacote(%L, %L, %L, ''pix'', %L) r',
    pg_temp.id('loja'), pg_temp.id(_cliente), v_modelo, gen_random_uuid()))::uuid;
  UPDATE public.client_packages SET sessions_used = _usadas, status = CASE WHEN _usadas = 4 THEN 'depleted' ELSE status END WHERE id = v;
  INSERT INTO ids VALUES (_nome, v);
END $f$;
CREATE FUNCTION pg_temp.cancela(_quem text, _pacote text, _motivo text DEFAULT 'mudou de cidade') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT concat_ws('':'', r ->> ''ok'', r ->> ''code'') FROM public.brizu_cancelar_pacote(%L, %L) r',
    pg_temp.id(_pacote), _motivo)) $f$;
CREATE FUNCTION pg_temp.situacao(_pacote text) RETURNS text LANGUAGE sql AS $f$
  SELECT cp.status || ':' || cp.sessions_used || ':' || (SELECT count(*) FROM private.brizu_cancelamentos_do_pacote x WHERE x.client_package_id = cp.id)
    FROM public.client_packages cp WHERE cp.id = pg_temp.id(_pacote) $f$;
-- o que cancelar não pode mudar no estabelecimento
CREATE FUNCTION pg_temp.dinheiro() RETURNS text LANGUAGE sql AS $f$
  SELECT md5(concat(
    (SELECT string_agg(f::text, '|' ORDER BY f.id) FROM public.finance_entries f WHERE f.shop_id = pg_temp.id('loja')), '#',
    (SELECT string_agg(c::text, '|' ORDER BY c.id) FROM public.commissions c WHERE c.shop_id = pg_temp.id('loja')), '#',
    (SELECT string_agg(l::text, '|' ORDER BY l.id) FROM public.loyalty_transactions l WHERE l.shop_id = pg_temp.id('loja')))) $f$;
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
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'administradora', 'gerente', 'recepcao', 'profissional', 'ex_membro', 'dona_de_outra', 'pessoa', 'estranho'] LOOP
    v := gen_random_uuid();
    INSERT INTO ids VALUES (q, v);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-cancela-pacote-' || v || '@teste.invalid', now());
  END LOOP;
  FOREACH q IN ARRAY ARRAY['dona', 'dona_de_outra'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
    VALUES ('{barbearia}', pg_temp.id(q), 'Prova cancelar pacote', 'prova-cancela-pacote-' || pg_temp.id(q), now() + interval '30 days', 'America/Sao_Paulo')
    RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE q WHEN 'dona' THEN 'loja' ELSE 'outra' END, v);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v, pg_temp.id(q), 'owner');
  END LOOP;
  v := pg_temp.id('loja');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v, pg_temp.id('socia'), 'owner'), (v, pg_temp.id('administradora'), 'admin'),
    (v, pg_temp.id('gerente'), 'manager'), (v, pg_temp.id('recepcao'), 'reception'), (v, pg_temp.id('profissional'), 'professional'),
    (v, pg_temp.id('ex_membro'), 'owner');
  DELETE FROM public.shop_members WHERE shop_id = v AND user_id = pg_temp.id('ex_membro');
  INSERT INTO public.professionals (shop_id, name) VALUES (v, 'Ficha da prova') RETURNING id INTO v;
  INSERT INTO ids VALUES ('ficha', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja'), 'Corte', 50, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('servico', v);
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (pg_temp.id('loja'), 'Cliente da prova', '61900003583', pg_temp.id('pessoa')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente apagada', '61900003584') RETURNING id INTO v;
  INSERT INTO ids VALUES ('apagada', v);
  SET LOCAL session_replication_role = origin;
  FOREACH q IN ARRAY ARRAY['pago', 'pago_da_socia', 'com_horario', 'vencido', 'depois_devolve'] LOOP
    PERFORM pg_temp.vende(q, 'cliente', 10000, 1);
  END LOOP;
  PERFORM pg_temp.vende('um_centavo', 'cliente', 1, 0);
  PERFORM pg_temp.vende('esgotado', 'cliente', 10000, 4);
  PERFORM pg_temp.vende('da_apagada', 'apagada', 10000, 0);
  PERFORM pg_temp.vende('cortesia', 'cliente', 0, 0);
  PERFORM pg_temp.vende('cortesia_da_administradora', 'cliente', 0, 0);
  -- uma comissão e um lançamento de pontos, para a prova de que nada disso muda
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.commissions (shop_id, professional_id, amount, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ficha'), 10, 'pending');
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason)
  VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), 'earn_points', 10, 'prova');
  SET LOCAL session_replication_role = origin;
END $$;

-- 1) quem alcança o quê
DO $$
DECLARE q text; r text; p text; antes text := pg_temp.dinheiro();
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.igual('1) a tabela fechada para ' || r, has_table_privilege(r, 'private.brizu_cancelamentos_do_pacote', 'SELECT, INSERT, UPDATE, DELETE')::text, 'false');
    PERFORM pg_temp.igual('1) nenhuma coluna do pacote se grava direto: ' || r, has_any_column_privilege(r, 'public.client_packages', 'UPDATE')::text, 'false');
  END LOOP;
  FOREACH p IN ARRAY ARRAY['pago', 'um_centavo'] LOOP
    FOREACH q IN ARRAY ARRAY['administradora', 'gerente', 'recepcao', 'profissional', 'ex_membro', 'dona_de_outra', 'pessoa', 'estranho', 'visitante', 'servidor'] LOOP
      PERFORM pg_temp.igual('1) não cancela ' || p || ': ' || q, pg_temp.cancela(q, p), 'ERRO 42501');
    END LOOP;
  END LOOP;
  FOREACH q IN ARRAY ARRAY['recepcao', 'profissional', 'ex_membro', 'dona_de_outra', 'pessoa', 'estranho', 'visitante', 'servidor'] LOOP
    PERFORM pg_temp.igual('1) não cancela cortesia: ' || q, pg_temp.cancela(q, 'cortesia'), 'ERRO 42501');
    PERFORM pg_temp.igual('1) não lê quem cancelou: ' || q,
      pg_temp.como(q, format('SELECT count(*)::text FROM public.brizu_cancelamentos_dos_pacotes(%L)', pg_temp.id('loja'))), 'ERRO 42501');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'administradora', 'gerente', 'recepcao', 'pessoa', 'servidor'] LOOP
    PERFORM pg_temp.igual('1) ATAQUE: gravar o status direto: ' || q,
      pg_temp.como(q, format('UPDATE public.client_packages SET status = ''canceled'' WHERE id = %L RETURNING status', pg_temp.id('pago'))), 'ERRO 42501');
  END LOOP;
  PERFORM pg_temp.igual('1) nada mudou', concat_ws(',', pg_temp.situacao('pago'), pg_temp.situacao('um_centavo'), pg_temp.situacao('cortesia')),
    'active:1:0,active:0:0,active:0:0');
  PERFORM pg_temp.igual('1) a gerente cancela a cortesia', pg_temp.cancela('gerente', 'cortesia'), 'true');
  PERFORM pg_temp.igual('1) a administradora também', pg_temp.cancela('administradora', 'cortesia_da_administradora'), 'true');
  PERFORM pg_temp.igual('1) a sócia cancela o pago', pg_temp.cancela('socia', 'pago_da_socia'), 'true');
  PERFORM pg_temp.igual('1) o dinheiro não mudou', pg_temp.dinheiro(), antes);
END $$;

-- 2) o que segura
DO $$
BEGIN
  PERFORM pg_temp.igual('2) sem motivo', pg_temp.cancela('dona', 'pago', '  '), 'false:MOTIVO_OBRIGATORIO');
  PERFORM pg_temp.igual('2) motivo nulo', pg_temp.cancela('dona', 'pago', NULL), 'false:MOTIVO_OBRIGATORIO');
  PERFORM pg_temp.igual('2) motivo curto', pg_temp.cancela('dona', 'pago', ' ab '), 'false:MOTIVO_OBRIGATORIO');
  PERFORM pg_temp.igual('2) motivo longo', pg_temp.cancela('dona', 'pago', repeat('a', 201)), 'false:MOTIVO_OBRIGATORIO');
  PERFORM pg_temp.igual('2) esgotado', pg_temp.cancela('dona', 'esgotado'), 'false:ESGOTADO');
  PERFORM pg_temp.marca('aberto', 'com_horario', 'confirmed', interval '2 days');
  PERFORM pg_temp.igual('2) horário em aberto', pg_temp.cancela('dona', 'com_horario'), 'false:HORARIO_MARCADO');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('2) plano suspenso', pg_temp.cancela('dona', 'pago'), 'ERRO 42501 plano');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('2) nenhuma recusa mexeu', concat_ws(',', pg_temp.situacao('pago'), pg_temp.situacao('esgotado'), pg_temp.situacao('com_horario')),
    'active:1:0,depleted:4:0,active:1:0');
END $$;

-- 3) cancelar
DO $$
DECLARE antes text := pg_temp.dinheiro();
BEGIN
  PERFORM pg_temp.igual('3) a dona cancela', pg_temp.cancela('dona', 'pago', '  mudou de cidade  '), 'true');
  PERFORM pg_temp.igual('3) cancelado, com um registro só', pg_temp.situacao('pago'), 'canceled:1:1');
  PERFORM pg_temp.igual('3) de novo é recusado', pg_temp.cancela('socia', 'pago', 'outro motivo'), 'false:JA_CANCELADO');
  PERFORM pg_temp.igual('3) fica quem, quando e por quê', (SELECT concat_ws(':', x.cancelado_por = pg_temp.id('dona'), x.motivo, x.cancelado_em >= now())
    FROM private.brizu_cancelamentos_do_pacote x WHERE x.client_package_id = pg_temp.id('pago')), 't:mudou de cidade:t');
  PERFORM pg_temp.igual('3) a gerente lê', pg_temp.como('gerente', format(
    'SELECT x.motivo FROM public.brizu_cancelamentos_dos_pacotes(%L) x WHERE x.client_package_id = %L', pg_temp.id('loja'), pg_temp.id('pago'))), 'mudou de cidade');
  PERFORM pg_temp.igual('3) não gasta mais sessão', pg_temp.como('servidor', format(
    'SELECT r.ok || '':'' || r.error FROM public.consume_package_session(%L) r', pg_temp.id('pago'))), 'false:not_active');
  UPDATE public.shops SET trial_ends_at = now() - interval '40 days' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('3) o plano venceu mesmo', private.brizu_so_vencido(pg_temp.id('loja'))::text, 'true');
  PERFORM pg_temp.igual('3) plano vencido cancela', pg_temp.cancela('dona', 'vencido'), 'true');
  UPDATE public.shops SET trial_ends_at = now() + interval '30 days' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('3) receita, comissão e pontos iguais', pg_temp.dinheiro(), antes);
END $$;

-- 4) a sessão não volta para pacote cancelado, por nenhum caminho
DO $$
BEGIN
  -- concluído antes de cancelar o pacote; depois alguém desfaz a conclusão e cancela o horário
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id('aberto');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('4) sem horário em aberto, cancela', pg_temp.cancela('dona', 'com_horario'), 'true');
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'confirmed' WHERE id = pg_temp.id('aberto');
  SET LOCAL session_replication_role = origin;
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id('aberto');
  PERFORM pg_temp.igual('4) o horário caiu, e a sessão não voltou', pg_temp.situacao('com_horario'), 'canceled:1:1');
  PERFORM pg_temp.igual('4) e o histórico diz por quê', (SELECT h.motivo || ':' || (h.detalhes ->> 'devolvida') FROM public.appointment_status_history h
    WHERE h.appointment_id = pg_temp.id('aberto') AND h.evento = 'pacote_estorno'), 'PACOTE_INATIVO:false');
END $$;

-- 5) devolver depois
DO $$
DECLARE c uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.cancela('dona', 'depois_devolve');
  PERFORM pg_temp.igual('5) a dona devolve o cancelado', pg_temp.como('dona', format(
    'SELECT public.brizu_devolver_do_pacote(%L, 7500, ''pix'', NULL, %L) ->> ''ok''', pg_temp.id('depois_devolve'), c)), 'true');
  PERFORM pg_temp.igual('5) e desfaz', pg_temp.como('dona', format('SELECT public.brizu_desfazer_devolucao(%L) ->> ''ok''', c)), 'true');
  PERFORM pg_temp.igual('5) continua cancelado', pg_temp.situacao('depois_devolve'), 'canceled:1:1');
END $$;

-- 6) o cliente e a ficha apagada
DO $$
DECLARE c uuid := gen_random_uuid();
  meu text := 'SELECT (p.cancelado_em IS NOT NULL)::text FROM public.brizu_meus_pacotes() p WHERE p.id = %L';
BEGIN
  PERFORM pg_temp.igual('6) o cliente vê a data', pg_temp.como('pessoa', format(meu, pg_temp.id('pago'))), 'true');
  PERFORM pg_temp.igual('6) o que vale não tem data', pg_temp.como('pessoa', format(meu, pg_temp.id('um_centavo'))), 'false');
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_devolver_do_pacote(%L, 1, ''pix'', NULL, %L)::text', pg_temp.id('um_centavo'), c));
  PERFORM pg_temp.igual('6) o cancelado por devolução também tem', pg_temp.como('pessoa', format(meu, pg_temp.id('um_centavo'))), 'true');
  PERFORM pg_temp.igual('6) o motivo não chega ao cliente', (pg_temp.como('pessoa', 'SELECT string_agg(p::text, ''|'') FROM public.brizu_meus_pacotes() p') ~ 'mudou de cidade')::text, 'false');

  UPDATE public.clients SET anonimizada_em = now() WHERE id IN (pg_temp.id('cliente'), pg_temp.id('apagada'));
  PERFORM pg_temp.igual('6) o motivo some com a ficha, e o rastro fica', (SELECT count(x.motivo) || ' de ' || (count(*) > 0)
    FROM private.brizu_cancelamentos_do_pacote x WHERE x.shop_id = pg_temp.id('loja')), '0 de true');
  PERFORM pg_temp.igual('6) o pacote da ficha anonimizada ainda se cancela', pg_temp.cancela('dona', 'da_apagada', 'Maria pediu por telefone'), 'true');
  PERFORM pg_temp.igual('6) e o motivo não entra', (SELECT coalesce(x.motivo, 'nada') FROM private.brizu_cancelamentos_do_pacote x
    WHERE x.client_package_id = pg_temp.id('da_apagada')), 'nada');
END $$;

SELECT 'ok: cancelar pacote sem devolver' AS resultado;
ROLLBACK;
