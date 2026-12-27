-- Leitura de comandas e comanda_items por papel (migração 20261124002210,
-- PLANO-BRIZU R24 parte A), pela API de verdade: sessão authenticator com o
-- papel e o JWT de cada pessoa (por isso roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   gestão (dona pelo owner_id, admin, manager): todas as comandas da loja;
--   recepção: abertas e fechadas/canceladas desde 00:00 de hoje no fuso da loja
--     (nem a fechada ontem às 23:59, nem a de 3 dias atrás, nem a sem data);
--   profissional, cliente, usuário sem vínculo e dona de OUTRA loja: nenhuma;
--   anon: sem SELECT (permission denied);
--   comanda_items segue a comanda mãe; incluir item só a equipe de atendimento.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.anonimo() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  EXECUTE 'SET LOCAL ROLE anon';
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
-- o que cada pessoa viu: nome da comanda (pela tabela ids) por pessoa
CREATE TEMP TABLE viu (quem text, comanda text) ON COMMIT DROP;
GRANT SELECT, INSERT ON viu TO PUBLIC;
CREATE TEMP TABLE viu_item (quem text, item text) ON COMMIT DROP;
GRANT SELECT, INSERT ON viu_item TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.confere(boolean, text),
  pg_temp.id(text) TO PUBLIC;

-- montagem: loja A no fuso de Brasília; instantes relativos ao início de HOJE na loja
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_gerente uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid(); v_cliente uuid := gen_random_uuid();
  v_solto uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_ini timestamptz; v_c uuid;
  v_ficha_cliente uuid; v_ficha_prof uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-cmd-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recep, v_prof, v_cliente, v_solto, v_dona_b]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Cmd A', 'prova-cmd-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days',
          'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Cmd B', 'prova-cmd-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days',
          'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional'), (v_loja_b, v_dona_b, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, user_id)
  VALUES (v_loja, 'Cliente Prova', '+5511900000000', v_cliente)
  RETURNING id INTO v_ficha_cliente;
  INSERT INTO public.professionals (shop_id, name, user_id)
  VALUES (v_loja, 'Profissional Prova', v_prof)
  RETURNING id INTO v_ficha_prof;

  INSERT INTO ids VALUES ('dona', v_dona), ('admin', v_admin), ('gerente', v_gerente), ('recep', v_recep),
    ('prof', v_prof), ('cliente', v_cliente), ('solto', v_solto), ('dona_b', v_dona_b),
    ('loja', v_loja), ('loja_b', v_loja_b);

  -- 00:00 de hoje em Brasília, calculado aqui de forma independente da função
  v_ini := date_trunc('day', statement_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  PERFORM pg_temp.confere(public.brizu_inicio_do_dia_da_loja(v_loja) = v_ini,
    'início do dia da loja deveria ser ' || v_ini || ', veio ' || public.brizu_inicio_do_dia_da_loja(v_loja));
  -- (loja em outro fuso não existe: a CHECK shops_timezone_unico_chk só aceita
  -- America/Sao_Paulo; a função usa shops.timezone mesmo assim)
  -- loja inexistente: o mesmo fuso padrão do app (America/Sao_Paulo)
  PERFORM pg_temp.confere(public.brizu_inicio_do_dia_da_loja(gen_random_uuid()) = v_ini,
    'loja inexistente deveria cair em America/Sao_Paulo');

  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at) VALUES (v_loja, 'open', 1000, v_ini - interval '2 days')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('aberta', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 2000, v_ini + interval '1 minute')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_hoje', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'canceled', 0, v_ini)
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('cancelada_hoje', v_c);
  -- cancelada antiga SEM data (legado; dz23_cancel_comanda grava closed_at): a gestão vê,
  -- a recepção não (fica no passo 7 do pré-voo)
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'canceled', 0, NULL)
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('cancelada_sem_data', v_c);
  -- fechada com data DEPOIS de agora (dado anômalo): a gestão vê, a recepção não
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 7000, now() + interval '2 days')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_futura', v_c);
  -- aberta que a recepção vai cancelar pela RPC de verdade (dz23_cancel_comanda)
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at) VALUES (v_loja, 'open', 0, v_ini)
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('para_cancelar', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 3000, v_ini - interval '1 minute')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_ontem_2359', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 4000, v_ini - interval '3 days')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_3_dias', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 5000, NULL)
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('fechada_sem_data', v_c);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja_b, 'closed', 6000, v_ini + interval '1 minute')
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('da_loja_b', v_c);

  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at) VALUES (v_loja_b, 'open', 0, v_ini)
    RETURNING id INTO v_c; INSERT INTO ids VALUES ('aberta_da_loja_b', v_c);
  -- as comandas da loja A são DO cliente e DO profissional da prova: nenhuma
  -- política por client_id/professional_id pode devolvê-las a eles
  UPDATE public.comandas SET client_id = v_ficha_cliente, professional_id = v_ficha_prof
   WHERE shop_id = v_loja;

  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('aberta'), v_loja, 'other', 'item_aberta', 1000, 1, 1000),
         (pg_temp.id('fechada_3_dias'), v_loja, 'other', 'item_3_dias', 4000, 1, 4000);
  SET LOCAL session_replication_role = origin;
END $$;

-- o conjunto EXATO de políticas das duas tabelas (nenhuma permissiva sobrando)
DO $$
DECLARE v text[];
BEGIN
  SELECT array_agg(p.chave ORDER BY p.chave COLLATE "C") INTO v
    FROM (SELECT tablename || ':' || policyname || ':' || cmd || ':' || permissive AS chave
            FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('comandas', 'comanda_items')) p;
  PERFORM pg_temp.confere(v = ARRAY[
      'comanda_items:brizu_no_suporte:ALL:RESTRICTIVE',
      'comanda_items:comanda_items_inclusao_pela_equipe:INSERT:PERMISSIVE',
      'comanda_items:comanda_items_leitura_pela_comanda:SELECT:PERMISSIVE',
      'comanda_items:dz23_write_gate:ALL:RESTRICTIVE',
      'comandas:brizu_no_suporte:ALL:RESTRICTIVE',
      'comandas:comandas_leitura_gestao:SELECT:PERMISSIVE',
      'comandas:comandas_leitura_recepcao_do_dia:SELECT:PERMISSIVE',
      'comandas:dz23_write_gate:ALL:RESTRICTIVE'],
    'políticas de comandas/comanda_items fora do esperado: ' || v::text);
  -- escrita direta: nenhuma em comandas; em comanda_items só INSERT (de colunas)
  PERFORM pg_temp.confere(
    NOT has_table_privilege('authenticated', 'public.comandas', 'INSERT')
    AND NOT has_any_column_privilege('authenticated', 'public.comandas', 'INSERT')
    AND NOT has_any_column_privilege('authenticated', 'public.comandas', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.comandas', 'DELETE')
    AND NOT has_any_column_privilege('authenticated', 'public.comanda_items', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.comanda_items', 'DELETE'),
    'authenticated ganhou escrita direta em comandas/comanda_items');
END $$;

-- privilégios: anon nada; authenticated SELECT em comandas, SELECT/INSERT em itens
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_table_privilege('anon', 'public.comandas', 'SELECT'), 'anon lê comandas');
  PERFORM pg_temp.confere(NOT has_table_privilege('anon', 'public.comanda_items', 'SELECT'), 'anon lê comanda_items');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_inicio_do_dia_da_loja(uuid)', 'EXECUTE'),
    'anon executa brizu_inicio_do_dia_da_loja');
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'public.brizu_inicio_do_dia_da_loja(uuid)', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_inicio_do_dia_da_loja (a RLS precisa)');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- cada pessoa lê as comandas e os itens das duas lojas
DO $$
DECLARE q record;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('dona'), ('admin'), ('gerente'), ('recep'), ('prof'), ('cliente'),
                                 ('solto'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    INSERT INTO viu
      SELECT q.quem, i.nome
        FROM public.comandas c JOIN ids i ON i.id = c.id
       WHERE c.shop_id IN (pg_temp.id('loja'), pg_temp.id('loja_b'));
    INSERT INTO viu_item
      SELECT q.quem, it.name
        FROM public.comanda_items it
       WHERE it.shop_id IN (pg_temp.id('loja'), pg_temp.id('loja_b'));
    RESET ROLE;
  END LOOP;
END $$;

DO $$
DECLARE
  v_todas text[] := ARRAY['aberta', 'cancelada_hoje', 'cancelada_sem_data', 'fechada_3_dias', 'fechada_futura', 'fechada_hoje', 'fechada_ontem_2359', 'fechada_sem_data', 'para_cancelar'];
  v_recep text[] := ARRAY['aberta', 'cancelada_hoje', 'fechada_hoje', 'para_cancelar'];
  q record; v_viu text[];
BEGIN
  FOR q IN SELECT * FROM (VALUES ('dona'), ('admin'), ('gerente')) AS t(quem) LOOP
    SELECT coalesce(array_agg(comanda ORDER BY comanda COLLATE "C"), '{}') INTO v_viu FROM viu WHERE viu.quem = q.quem;
    PERFORM pg_temp.confere(v_viu = v_todas, q.quem || ' deveria ver todas as comandas da loja A, viu ' || v_viu::text);
    PERFORM pg_temp.confere(
      (SELECT array_agg(item ORDER BY item COLLATE "C") FROM viu_item WHERE viu_item.quem = q.quem) = ARRAY['item_3_dias', 'item_aberta'],
      q.quem || ' deveria ver os dois itens');
  END LOOP;

  SELECT coalesce(array_agg(comanda ORDER BY comanda COLLATE "C"), '{}') INTO v_viu FROM viu WHERE quem = 'recep';
  PERFORM pg_temp.confere(v_viu = v_recep,
    'recepção deveria ver só aberta e fechada/cancelada de hoje (nem ontem 23:59, nem 3 dias, nem sem data), viu ' || v_viu::text);
  PERFORM pg_temp.confere(
    (SELECT coalesce(array_agg(item), '{}') FROM viu_item WHERE quem = 'recep') = ARRAY['item_aberta'],
    'recepção deveria ver só o item da comanda aberta');

  FOR q IN SELECT * FROM (VALUES ('prof'), ('cliente'), ('solto'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM viu WHERE viu.quem = q.quem AND viu.comanda NOT IN ('da_loja_b', 'aberta_da_loja_b')),
      q.quem || ' não deveria ver comanda nenhuma da loja A');
    PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM viu_item WHERE viu_item.quem = q.quem),
      q.quem || ' não deveria ver item nenhum da loja A');
  END LOOP;
  -- a dona da loja B vê a própria comanda (a política não quebrou a gestão de outra loja)
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM viu WHERE quem = 'dona_b' AND comanda = 'da_loja_b'),
    'dona B deveria ver a comanda da própria loja');
  -- ninguém da loja A vê a comanda da loja B
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM viu WHERE quem <> 'dona_b' AND comanda IN ('da_loja_b', 'aberta_da_loja_b')),
    'alguém da loja A viu a comanda da loja B');
END $$;

-- anon: sem SELECT
DO $$
DECLARE v int;
BEGIN
  PERFORM pg_temp.anonimo();
  BEGIN
    SELECT count(*) INTO v FROM public.comandas;
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: anon leu comandas (%)', v;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

-- incluir item: a recepção inclui na comanda aberta; o profissional não
DO $$
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('aberta'), pg_temp.id('loja'), 'other', 'item_da_recepcao', 500, 1, 500);
  RESET ROLE;
  PERFORM pg_temp.como(pg_temp.id('prof'));
  BEGIN
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('aberta'), pg_temp.id('loja'), 'other', 'item_do_profissional', 500, 1, 500);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: profissional incluiu item na comanda';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  -- a recepção da loja A não inclui item numa comanda da loja B (nem com o
  -- shop_id da A) nem numa comanda já fechada
  PERFORM pg_temp.como(pg_temp.id('recep'));
  BEGIN
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('aberta_da_loja_b'), pg_temp.id('loja'), 'other', 'item_em_outra_loja', 500, 1, 500);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: recepção da loja A incluiu item na comanda da loja B';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    -- recusada pela RLS (42501) ou antes, pelo gatilho que não acha a comanda na loja
    IF SQLERRM LIKE 'FALHOU:%' OR NOT (SQLSTATE = '42501' OR SQLERRM LIKE 'comanda not found%') THEN
      RAISE;
    END IF;
  END;
  PERFORM pg_temp.como(pg_temp.id('recep'));
  BEGIN
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('fechada_hoje'), pg_temp.id('loja'), 'other', 'item_em_fechada', 500, 1, 500);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: recepção incluiu item numa comanda fechada';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    -- recusada pelo gatilho de comanda aberta (dispara antes) ou pela RLS (42501)
    IF SQLERRM LIKE 'FALHOU:%' OR NOT (SQLSTATE = '42501' OR SQLERRM LIKE 'comanda is not open%') THEN
      RAISE;
    END IF;
  END;
END $$;
-- cancelar pela RPC de verdade: dz23_cancel_comanda grava closed_at, então a
-- cancelada de hoje continua aparecendo para a recepção (não some da tela)
DO $$
DECLARE r record; v_status text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  SELECT * INTO r FROM public.dz23_cancel_comanda(pg_temp.id('loja'), pg_temp.id('para_cancelar'));
  SELECT c.status INTO v_status FROM public.comandas c WHERE c.id = pg_temp.id('para_cancelar');
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok, 'a recepção não conseguiu cancelar pela RPC: ' || coalesce(r.reason, '?'));
  PERFORM pg_temp.confere(v_status = 'canceled',
    'depois de cancelar, a recepção deveria ver a comanda como cancelada, viu ' || coalesce(v_status, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.comanda_items WHERE comanda_id = pg_temp.id('aberta')) = 2,
    'a comanda aberta deveria ter o item original e o da recepção');
END $$;

ROLLBACK;
