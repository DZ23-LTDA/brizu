-- Telas de quem herdou o número (20261124003336): ligada só pelo telefone e sem confirmação, a conta não lê o
-- cadastro, os pontos, o pacote, a assinatura nem o histórico de antes, inclusive o nome de quem foi atendido;
-- não mexe no horário marcado mais de 90 dias antes. A leitura é feita com o papel do cliente, como pela API.
-- Número reciclado na conta nascida do WhatsApp: na MESMA conta, em aparelho não provado, o novo dono não lê nada
-- (20261124003479); a conta NOVA que o código cria depois de 90 dias parados (20261124003378) também não.
-- Roda numa transação e DESFAZ tudo (ROLLBACK):  npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql INTO r;
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);
    RETURN 'ERRO ' || SQLSTATE;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $$;

-- o que a conta lê, numa linha: cadastro, pontos, extrato, pacote e horários (pelo nome do atendido). A
-- assinatura do clube não tem leitura pela API (sem privilégio na tabela).
CREATE FUNCTION pg_temp.ve(_uid uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.como(_uid, $q$
    SELECT concat_ws(' ',
      'cadastro=' || (SELECT coalesce(string_agg(name, ','), '-') FROM public.clients),
      'pontos=' || (SELECT coalesce(sum(points)::text, '-') FROM public.loyalty_accounts),
      'extrato=' || (SELECT coalesce(string_agg(reason, ',' ORDER BY reason), '-') FROM public.loyalty_transactions),
      'pacotes=' || (SELECT count(*) FROM public.brizu_meus_pacotes()),
      'horarios=' || (SELECT coalesce(string_agg(atendido_nome, ',' ORDER BY atendido_nome), '-')
                        FROM public.appointments))
  $q$)
$$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_b constant uuid := gen_random_uuid();   -- herdou o número e ligou só pelo telefone
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_pac uuid;
  v_velho uuid; v_perto uuid; v_longe uuid; v_dele uuid;
  v_antes constant timestamptz := now() - interval '200 days';
  v_r text;
  v_wa constant uuid := gen_random_uuid();
  v_nova constant uuid := gen_random_uuid();
  v_ficha_wa uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'th-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_b]) u;
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (v_b, 'phone', '11944443333');
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_dona, 'Estúdio TH', 'prova-th-' || replace(v_dona::text, '-', ''), ARRAY['barbearia']) RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'ANTIGA', '11944443333', v_antes) RETURNING id INTO v_ficha;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points) VALUES (v_loja, v_ficha, 77);
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason, created_at)
  VALUES (v_loja, v_ficha, 'earn_points', 77, 'ANTIGO-PONTO', v_antes);
  INSERT INTO public.service_packages (shop_id, name, total_sessions) VALUES (v_loja, 'Pacote', 5) RETURNING id INTO v_pac;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, purchased_at, status)
  VALUES (v_loja, v_ficha, v_pac, 5, v_antes, 'active');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_antes, v_antes + interval '1 hour', 'completed', 80, v_antes, 'FILHO-ANTIGO')
  RETURNING id INTO v_velho;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', 80,
          now() - interval '30 days', 'PERTO') RETURNING id INTO v_perto;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() + interval '4 days', now() + interval '4 days 1 hour', 'confirmed', 80,
          now() - interval '100 days', 'FILHO-LONGE') RETURNING id INTO v_longe;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, atendido_nome, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() - interval '150 days', now() - interval '150 days' + interval '1 hour',
          'completed', 80, v_antes, 'MEU', v_b) RETURNING id INTO v_dele;
  SET LOCAL session_replication_role = origin;
  -- as duas colunas de ligação: cada uma tem política própria a respeitar
  UPDATE public.clients SET auth_user_id = v_b, user_id = v_b WHERE id = v_ficha;

  v_r := pg_temp.ve(v_b);
  IF v_r <> 'cadastro=- pontos=- extrato=- pacotes=0 horarios=MEU,PERTO' THEN
    RAISE EXCEPTION 'ficha a confirmar mostrou: %', v_r;
  END IF;
  -- o app ainda sabe da ficha (para listar os horários da conta e pedir a confirmação), sem dado dela
  v_r := pg_temp.como(v_b, 'SELECT string_agg(shop_id || '':'' || aberta, '','') FROM public.brizu_minhas_fichas()');
  IF v_r <> v_loja || ':false' THEN RAISE EXCEPTION 'minhas fichas: %', v_r; END IF;
  -- cada coluna de ligação sozinha também traz a ficha
  UPDATE public.clients SET auth_user_id = v_b, user_id = NULL WHERE id = v_ficha;
  v_r := pg_temp.como(v_b, 'SELECT string_agg(shop_id::text, '','') FROM public.brizu_minhas_fichas()');
  IF v_r IS DISTINCT FROM v_loja::text THEN RAISE EXCEPTION 'só auth_user_id: %', v_r; END IF;
  UPDATE public.clients SET auth_user_id = NULL, user_id = v_b WHERE id = v_ficha;
  v_r := pg_temp.como(v_b, 'SELECT string_agg(shop_id::text, '','') FROM public.brizu_minhas_fichas()');
  IF v_r IS DISTINCT FROM v_loja::text THEN RAISE EXCEPTION 'só user_id: %', v_r; END IF;
  UPDATE public.clients SET auth_user_id = v_b, user_id = v_b WHERE id = v_ficha;
  -- e não renomeia o cadastro de quem estava antes
  PERFORM pg_temp.como(v_b, 'WITH x AS (UPDATE public.clients SET name = ''NOVA'' RETURNING 1) SELECT count(*) FROM x');
  IF (SELECT name FROM public.clients WHERE id = v_ficha) <> 'ANTIGA' THEN RAISE EXCEPTION 'renomeou'; END IF;

  -- o horário marcado há muito não se cancela nem se confirma pela conta; o recente, sim
  PERFORM pg_temp.como(v_b, format('SELECT ok::text FROM public.cancel_appointment(%L, NULL)', v_longe));
  PERFORM pg_temp.como(v_b, format('SELECT public.brizu_confirmar_presenca_do_cliente(%L)::text', v_longe));
  IF (SELECT status || '/' || (client_confirmed_at IS NULL) FROM public.appointments WHERE id = v_longe)
     <> 'confirmed/true' THEN
    RAISE EXCEPTION 'mexeu no horário de antes';
  END IF;
  PERFORM pg_temp.como(v_b, format('SELECT public.brizu_confirmar_presenca_do_cliente(%L)::text', v_perto));
  IF (SELECT client_confirmed_at FROM public.appointments WHERE id = v_perto) IS NULL THEN
    RAISE EXCEPTION 'o recente não se confirma';
  END IF;
  -- a equipe segue trabalhando no horário antigo
  UPDATE public.appointments SET client_confirmed_at = now() WHERE id = v_longe;

  -- o que entra depois da ligação é da conta
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason, created_at)
  VALUES (v_loja, v_ficha, 'earn_points', 1, 'NOVO-PONTO', now() + interval '1 second');
  v_r := pg_temp.ve(v_b);
  IF v_r NOT LIKE '%extrato=NOVO-PONTO %' THEN RAISE EXCEPTION 'posterior: %', v_r; END IF;

  -- confirmada pelo estabelecimento: tudo volta
  UPDATE private.brizu_ficha_ligada SET confirmada_em = now() WHERE client_id = v_ficha AND user_id = v_b;
  v_r := pg_temp.ve(v_b);
  IF v_r <> 'cadastro=ANTIGA pontos=78 extrato=ANTIGO-PONTO,NOVO-PONTO pacotes=1 horarios=FILHO-ANTIGO,FILHO-LONGE,MEU,PERTO' THEN
    RAISE EXCEPTION 'confirmada: %', v_r;
  END IF;

  IF has_function_privilege('anon', 'public.brizu_minhas_fichas()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_horario_mostra(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_ficha_aberta_no_atendimento(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'aberto para quem não deve';
  END IF;

  -- número reciclado: a ligação tem 200 dias e o número ficou parado; quem entra pelo código é outra pessoa
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_wa, 'wa_11944445555@dz23.local', v_antes), (v_nova, 'th-' || v_nova || '@teste.invalid', now());
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
  VALUES (v_wa, 'phone', '11944445555');
  INSERT INTO public.clients (shop_id, name, phone, created_at, auth_user_id, user_id)
  VALUES (v_loja, 'DONO-ANTIGO', '11944445555', v_antes, v_wa, v_wa) RETURNING id INTO v_ficha_wa;
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone)
  VALUES (v_ficha_wa, v_wa, v_antes, true);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
                                   created_at, atendido_nome, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha_wa, v_antes + interval '1 day', v_antes + interval '1 day 1 hour',
          'completed', 80, v_antes, 'DO-ANTIGO-DONO', v_wa);
  SET LOCAL session_replication_role = origin;
  -- mesma conta, aparelho não provado: nada
  v_r := pg_temp.ve(v_wa);
  IF v_r <> 'cadastro=- pontos=- extrato=- pacotes=0 horarios=-' THEN
    RAISE EXCEPTION 'ATAQUE: número reciclado leu na mesma conta: %', v_r;
  END IF;
  -- a conta nova também não lê nada
  v_r := pg_temp.ve(v_nova);
  IF v_r <> 'cadastro=- pontos=- extrato=- pacotes=0 horarios=-' THEN
    RAISE EXCEPTION 'conta nova leu: %', v_r;
  END IF;
END $$;

ROLLBACK;
