-- O cliente entra na lista de espera, vê os pedidos dele e sai (migração 20261124003590, R62 A4):
--   só com o telefone confirmado e provado da conta; repetir o pedido não cria outro; três por estabelecimento;
--   dia, serviço, profissional, plano, WhatsApp e número bloqueado conferidos no banco;
--   cada um só vê e só tira o que é seu, em todos os papéis; sair vale com o plano vencido; a equipe não escolhe quem pediu;
--   a ficha é a do número provado (a da conta, a solta, uma nova, ou uma a conferir se o número é de outra conta);
--   quem pediu recebe a oferta da 20261124003417, e a cópia do titular traz o pedido.
-- Dois pedidos ao mesmo tempo: cliente-na-fila-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- o que o comando devolve para aquela pessoa (sem nome = visita sem conta), ou o código da recusa
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; v_papel text := CASE WHEN _quem IS NULL THEN 'anon' ELSE 'authenticated' END;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', pg_temp.id(_quem), 'role', v_papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', v_papel);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- "ok" ou o motivo da recusa
CREATE FUNCTION pg_temp.entra(_quem text, _dias integer, _prof text DEFAULT NULL, _serv text DEFAULT 'corte', _loja text DEFAULT 'loja') RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  v := pg_temp.como(_quem, format('SELECT public.brizu_entrar_na_fila(%L, (now() AT TIME ZONE ''America/Sao_Paulo'')::date + %s, %L, %L)::text',
    pg_temp.id(_loja), _dias, pg_temp.id(_serv), pg_temp.id(_prof)));
  RETURN CASE WHEN v NOT LIKE '{%' THEN v WHEN (v::jsonb ->> 'ok')::boolean THEN 'ok' ELSE v::jsonb ->> 'code' END;
END $f$;
CREATE FUNCTION pg_temp.ve(_quem text) RETURNS integer LANGUAGE sql AS $f$
  SELECT jsonb_array_length(pg_temp.como(_quem, 'SELECT public.brizu_minhas_esperas()::text')::jsonb)
$f$;
CREATE FUNCTION pg_temp.linhas(_quem text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.barber_waiting_list WHERE pedido_por = pg_temp.id(_quem)
$f$;

INSERT INTO ids (nome) VALUES ('dona'), ('admin'), ('manager'), ('reception'), ('professional'), ('ex'),
  ('ana'), ('solta'), ('rui'), ('bia'), ('sem_codigo'), ('sem_prova'), ('sem_fone'), ('reciclado'), ('loja'), ('outra'), ('p1'), ('p2'), ('corte'), ('barba');

DO $$
DECLARE q record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOR q IN SELECT nome, id, row_number() OVER (ORDER BY nome) AS n FROM ids
            WHERE nome NOT IN ('loja', 'outra', 'p1', 'p2', 'corte', 'barba') LOOP
    INSERT INTO auth.users (id, email, phone, phone_confirmed_at)
    VALUES (q.id, 'prova-cnf-' || q.id || '@teste.invalid',
            CASE WHEN q.nome <> 'sem_fone' THEN '55119' || lpad((34180000 + q.n)::text, 8, '0') END,
            CASE WHEN q.nome NOT IN ('sem_fone', 'sem_codigo') THEN now() END);
    IF q.nome NOT IN ('sem_fone', 'sem_codigo', 'sem_prova') THEN
      INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, provado_em)
      VALUES (q.id, 'phone', '119' || lpad((34180000 + q.n)::text, 8, '0'), now())
      ON CONFLICT (user_id, canal) DO UPDATE SET valor = EXCLUDED.valor;
    END IF;
    INSERT INTO public.profiles (id, full_name) VALUES (q.id, 'Prova ' || q.nome) ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  END LOOP;
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone, marketplace_visible, bookings_enabled, whatsapp_status)
  SELECT ARRAY['barbearia'], pg_temp.id(l), pg_temp.id('dona'), 'Prova ' || l, 'prova-cnf-' || l || '-' || pg_temp.id(l), 'active',
         now() + interval '20 days', 'America/Sao_Paulo', true, true, 'connected' FROM unnest(ARRAY['loja', 'outra']) AS l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(CASE r WHEN 'owner' THEN 'dona' ELSE r END), r::public.member_role
    FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) AS r ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (id, shop_id, name, user_id, active) VALUES
    (pg_temp.id('p1'), pg_temp.id('loja'), 'Paulo', pg_temp.id('professional'), true), (pg_temp.id('p2'), pg_temp.id('loja'), 'Pedro', NULL, false);
  INSERT INTO public.services (id, shop_id, name, duration_minutes, price) VALUES
    (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 30, 50), (pg_temp.id('barba'), pg_temp.id('loja'), 'Barba', 30, 40);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES
    (pg_temp.id('loja'), pg_temp.id('p1'), pg_temp.id('corte')), (pg_temp.id('loja'), pg_temp.id('p2'), pg_temp.id('corte')),
    (pg_temp.id('loja'), pg_temp.id('p2'), pg_temp.id('barba'));
  -- a ficha solta tem o número da conta "solta"; a do rui tem o número da conta "bia"
  INSERT INTO public.clients (shop_id, name, phone) SELECT pg_temp.id('loja'), 'Ficha Solta', substr(u.phone, 3) FROM auth.users u WHERE u.id = pg_temp.id('solta');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) SELECT pg_temp.id('loja'), 'Ficha do Rui', substr(u.phone, 3), pg_temp.id('rui') FROM auth.users u WHERE u.id = pg_temp.id('bia');
  SET LOCAL session_replication_role = origin;
END $$;

-- A: quem pode entrar
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.entra(NULL, 2) = '42501' AND pg_temp.como(NULL, 'SELECT public.brizu_minhas_esperas()::text') = '42501'
    AND pg_temp.como(NULL, format('SELECT public.brizu_sair_da_fila(%L)::text', pg_temp.id('loja'))) = '42501', 'A: a visita sem conta chamou as rotinas');
  PERFORM pg_temp.confere(pg_temp.como(NULL, format('SELECT public.brizu_fila_disponivel(%L)::text', pg_temp.id('loja'))) = 'true', 'A: a página não soube que há aviso');
  PERFORM pg_temp.confere(pg_temp.como(NULL, 'SELECT public.brizu_fila_disponivel(NULL)::text') = 'false', 'A: sem estabelecimento devia responder não');
  FOREACH q IN ARRAY ARRAY['sem_codigo', 'sem_prova', 'sem_fone'] LOOP
    PERFORM pg_temp.confere(pg_temp.entra(q, 2) = 'telefone_sem_confirmar', 'A: ' || q || ' entrou');
  END LOOP;
  -- qualquer pessoa com número provado pede para si, da equipe ou não, e só vê o seu
  FOREACH q IN ARRAY ARRAY['dona', 'admin', 'manager', 'reception', 'professional', 'ex', 'ana'] LOOP
    PERFORM pg_temp.confere(pg_temp.entra(q, 2) = 'ok' AND pg_temp.entra(q, 2) = 'ok', 'A: ' || q || ' não entrou');
    PERFORM pg_temp.confere(pg_temp.linhas(q) = 1 AND pg_temp.ve(q) = 1, 'A: ' || q || ': o mesmo pedido duas vezes devia ser um só, e só o dele');
  END LOOP;
END $$;

-- B: o que se pode pedir
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.entra('ana', -1) = 'dia_fora' AND pg_temp.entra('ana', 14) = 'dia_fora', 'B: dia fora dos 14 oferecidos');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 3, 'p2') = 'oferta_mudou', 'B: profissional inativo');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 3, NULL, 'barba') = 'oferta_mudou', 'B: serviço que ninguém ativo faz');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 3, NULL, 'corte', 'outra') = 'oferta_mudou', 'B: serviço de outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 0) = 'ok' AND pg_temp.entra('ana', 13, 'p1') = 'ok', 'B: hoje e o último dia deviam valer');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 5) = 'limite' AND pg_temp.linhas('ana') = 3, 'B: o quarto pedido');
  PERFORM pg_temp.confere(pg_temp.entra('ana', 13, 'p1') = 'ok', 'B: repetir um pedido já feito não esbarra no limite');
  SELECT string_agg(((w.window_end AT TIME ZONE 'America/Sao_Paulo')::time)::text || (w.window_start >= now() - interval '1 minute')::text, ' ') INTO v
    FROM public.barber_waiting_list w WHERE w.pedido_por = pg_temp.id('ana');
  PERFORM pg_temp.confere(v = '00:00:00true 00:00:00true 00:00:00true', 'B: a janela não é o dia do estabelecimento: ' || v);
END $$;

-- C: a ficha é a do número provado
DO $$
DECLARE c public.clients; n bigint;
BEGIN
  SELECT x.* INTO c FROM public.clients x JOIN public.barber_waiting_list w ON w.client_id = x.id WHERE w.pedido_por = pg_temp.id('ana') LIMIT 1;
  PERFORM pg_temp.confere(c.auth_user_id = pg_temp.id('ana') AND c.name = 'Prova ana', 'C: ficha nova devia nascer da conta');
  PERFORM pg_temp.confere(pg_temp.entra('solta', 2) = 'ok', 'C: solta');
  SELECT count(*) INTO n FROM public.clients x JOIN public.barber_waiting_list w ON w.client_id = x.id
   WHERE w.pedido_por = pg_temp.id('solta') AND x.name = 'Ficha Solta';
  PERFORM pg_temp.confere(n = 1, 'C: devia usar a ficha que já tinha o número');
  PERFORM pg_temp.confere(pg_temp.entra('bia', 2) = 'ok', 'C: bia');
  SELECT x.* INTO c FROM public.clients x JOIN public.barber_waiting_list w ON w.client_id = x.id WHERE w.pedido_por = pg_temp.id('bia');
  -- quem provou o número fica ligado à ficha nova (brizu_cadastro_ficha_liga_conta); nunca o dono da outra
  PERFORM pg_temp.confere(c.auth_user_id IS DISTINCT FROM pg_temp.id('rui') AND coalesce(c.auth_user_id, pg_temp.id('bia')) = pg_temp.id('bia')
    AND c.telefone_em_conciliacao AND c.name = 'Prova bia', 'C: número na ficha de outra conta devia virar ficha a conferir');
  PERFORM pg_temp.confere(public.exportar_dados_do_titular(pg_temp.id('bia'), '203.0.113.9', 'teste/1.0')::text LIKE '%janela_inicio%', 'C: a cópia do titular não trouxe o pedido');
  PERFORM pg_temp.confere(pg_temp.ve('rui') = 0 AND public.exportar_dados_do_titular(pg_temp.id('rui'), '203.0.113.9', 'teste/1.0')::text NOT LIKE '%janela_inicio%',
    'C: o dono da outra ficha viu o pedido');
  -- número que teve dono anterior (20261124003565): a ficha dele não recebe o pedido de quem tem o número hoje
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) SELECT pg_temp.id('loja'), 'Dono Anterior', substr(u.phone, 3) FROM auth.users u WHERE u.id = pg_temp.id('reciclado');
  INSERT INTO private.brizu_ficha_numero (client_id, saiu_em) SELECT id, now() FROM public.clients WHERE shop_id = pg_temp.id('loja') AND name = 'Dono Anterior';
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.entra('reciclado', 2) = 'ok', 'C: número que teve dono anterior não entrou');
  PERFORM pg_temp.confere((SELECT x.name = 'Prova reciclado' FROM public.clients x JOIN public.barber_waiting_list w ON w.client_id = x.id
     WHERE w.pedido_por = pg_temp.id('reciclado')), 'C: o pedido caiu na ficha do dono anterior do número');
  -- aparelho ainda por confirmar (20261124003479): não vê o que foi pedido antes de entrar
  INSERT INTO private.brizu_contas_por_aparelho (user_id) VALUES (pg_temp.id('solta'));
  PERFORM pg_temp.confere(pg_temp.ve('solta') = 0, 'C: aparelho por confirmar viu os pedidos da conta');
  DELETE FROM private.brizu_contas_por_aparelho WHERE user_id = pg_temp.id('solta');
  PERFORM pg_temp.confere(pg_temp.ve('solta') = 1, 'C: contraprova, sem a pendência a pessoa vê o pedido');
END $$;

-- D: ninguém mexe no que é dos outros, e a tabela segue fechada ao cliente
DO $$
DECLARE v_id uuid; q text; r text;
BEGIN
  SELECT id INTO v_id FROM public.barber_waiting_list WHERE pedido_por = pg_temp.id('bia');
  FOREACH q IN ARRAY ARRAY['dona', 'admin', 'manager', 'reception', 'professional', 'ex', 'ana', 'rui'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(q, format('SELECT public.brizu_sair_da_fila(%L)::text', v_id)) = 'false', 'D: ' || q || ' tirou o pedido da outra pessoa');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['professional', 'ex', 'ana', 'rui'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(q, 'SELECT count(*)::text FROM public.barber_waiting_list') = '0', 'D: ' || q || ' leu a tabela');
    r := pg_temp.como(q, format('INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end) SELECT %L, client_id, now(), now() + interval ''1 day'' FROM (SELECT %L::uuid AS client_id) x RETURNING id::text',
      pg_temp.id('loja'), (SELECT client_id FROM public.barber_waiting_list WHERE id = v_id)));
    PERFORM pg_temp.confere(r = '42501', 'D: ' || q || ' gravou direto na tabela: ' || coalesce(r, 'nulo'));
  END LOOP;
  -- a equipe vê pela visão quem foi a própria pessoa que pediu
  r := pg_temp.como('reception', format('SELECT (pedido_por IS NOT NULL)::text FROM public.fila_de_espera WHERE id = %L', v_id));
  PERFORM pg_temp.confere(r = 'true', 'D: a equipe não vê quem pediu: ' || coalesce(r, 'nulo'));
  -- a equipe lança alguém, e o banco não aceita que ela diga que foi a pessoa
  r := pg_temp.como('reception', format('INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end, pedido_por) VALUES (%L, %L, now(), now() + interval ''1 day'', %L) RETURNING coalesce(pedido_por::text, ''equipe'')',
    pg_temp.id('loja'), (SELECT client_id FROM public.barber_waiting_list WHERE id = v_id), pg_temp.id('ana')));
  PERFORM pg_temp.confere(r = 'equipe', 'D: a equipe escolheu quem pediu: ' || coalesce(r, 'nulo'));
  r := pg_temp.como('reception', format('UPDATE public.barber_waiting_list SET pedido_por = NULL, notes = ''x'' WHERE id = %L RETURNING pedido_por::text', v_id));
  PERFORM pg_temp.confere(r = pg_temp.id('bia')::text, 'D: a equipe apagou a marca de quem pediu');
  PERFORM pg_temp.confere(pg_temp.como('bia', format('SELECT public.brizu_sair_da_fila(%L)::text', v_id)) = 'true' AND pg_temp.linhas('bia') = 0, 'D: a própria pessoa não saiu');
END $$;

-- E: a vaga chega a quem pediu, e quem reservou some da lista dela
DO $$
DECLARE v_vaga uuid; v_ini timestamptz := ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2 + time '15:00') AT TIME ZONE 'America/Sao_Paulo'; v_ficha uuid;
BEGIN
  DELETE FROM public.barber_waiting_list WHERE pedido_por NOT IN (pg_temp.id('ana'), pg_temp.id('solta')) OR pedido_por IS NULL;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('p1'), pg_temp.id('corte'), v_ini, v_ini + interval '30 minutes', 'canceled', 50) RETURNING id INTO v_vaga;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere((SELECT string_agg(nome, ',' ORDER BY nome) FROM public.brizu_ofertas_da_vaga(pg_temp.id('loja'), v_vaga)) = 'Ficha Solta,Prova ana', 'E: a oferta não chegou a quem pediu');
  PERFORM pg_temp.confere(pg_temp.como('solta', 'SELECT public.brizu_minhas_esperas() -> 0 ->> ''avisada''') = 'true', 'E: a pessoa não vê que já foi avisada');
  SELECT client_id INTO v_ficha FROM public.barber_waiting_list WHERE pedido_por = pg_temp.id('solta');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (pg_temp.id('loja'), pg_temp.id('p1'), pg_temp.id('corte'), v_ficha, v_ini, v_ini + interval '30 minutes', 'confirmed', 50, now() + interval '1 minute');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.ve('solta') = 0, 'E: quem já reservou continua vendo o pedido');
END $$;

-- F: bloqueado, sem WhatsApp, plano vencido
DO $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO private.brizu_bloqueio_da_ficha (client_id, motivo, vale_ate)
  SELECT client_id, 'faltas', now() + interval '10 days' FROM public.barber_waiting_list WHERE pedido_por = pg_temp.id('solta');
  PERFORM pg_temp.confere(pg_temp.entra('solta', 4) = 'fale_com_o_estabelecimento', 'F: número bloqueado entrou');
  -- a ficha arquivada nem repete um pedido já feito: o aviso não sairia
  UPDATE public.clients SET archived_at = now() WHERE shop_id = pg_temp.id('loja') AND auth_user_id = pg_temp.id('ana');
  PERFORM pg_temp.confere(FOUND AND pg_temp.entra('ana', 13, 'p1') = 'fale_com_o_estabelecimento', 'F: ficha arquivada entrou');
  UPDATE public.clients SET archived_at = NULL WHERE shop_id = pg_temp.id('loja') AND auth_user_id = pg_temp.id('ana');
  UPDATE public.shops SET whatsapp_status = 'disconnected' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere(pg_temp.entra('bia', 2) = 'indisponivel', 'F: sem WhatsApp prometeu aviso');
  UPDATE public.shops SET whatsapp_status = 'connected', trial_ends_at = now() - interval '60 days', plan_status = 'expired' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere(pg_temp.entra('bia', 2) = 'indisponivel', 'F: plano vencido aceitou');
  SELECT id INTO v_id FROM public.barber_waiting_list WHERE pedido_por = pg_temp.id('ana') LIMIT 1;
  PERFORM pg_temp.confere(pg_temp.ve('ana') = 3 AND pg_temp.como('ana', format('SELECT public.brizu_sair_da_fila(%L)::text', v_id)) = 'true' AND pg_temp.ve('ana') = 2,
    'F: com o plano vencido a pessoa não viu ou não saiu');
  -- conta excluída leva os pedidos
  DELETE FROM auth.users WHERE id = pg_temp.id('ana');
  PERFORM pg_temp.confere(pg_temp.linhas('ana') = 0, 'F: a conta excluída deixou pedido');
  RAISE NOTICE 'OK: cliente na lista de espera';
END $$;

ROLLBACK;
