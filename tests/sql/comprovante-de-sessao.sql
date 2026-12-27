-- Sessão de pacote (20261124003430): comprovante e linha do recibo, por papel.
--   * balcão (dona, sócia, administração, gerência, recepção) lê; profissional, estranho e cliente não usam a
--     leitura da equipe;
--   * o cliente dono lê o dele pela regra do histórico, mesmo com o horário marcado pela equipe;
--   * o número é o da sessão atendida (003179), não o sessions_used da reserva nem o uso de hoje;
--   * agendado, cancelado, devolvido, com valor no atendimento ou sem número gravado: não há comprovante;
--   * com produto na comanda, o cliente ganha o papel SEM valores nem nomes; o balcão, com a comanda fechada,
--     usa o recibo (sem segundo papel); quem marcou pela própria conta e tem o recibo não ganha outro;
--   * equipe de outro estabelecimento não lê nada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();   -- membro com papel owner
  v_adm constant uuid := gen_random_uuid();
  v_gerencia constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_profissional constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_ex constant uuid := gen_random_uuid();      -- foi da recepção, marcou o horário e saiu
  v_fora constant uuid := gen_random_uuid();    -- dona de OUTRO estabelecimento
  v_loja uuid; v_outra uuid; v_prof uuid; v_ficha uuid; v_serv uuid; v_modelo uuid; v_pac uuid;
  v_a uuid; v_outro uuid; v_k uuid; v_j jsonb; v_quem uuid; v_caso text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'ses-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_cliente, v_estranho, v_ex, v_fora]) u;
  INSERT INTO public.shops (owner_id, name, slug, plan_status, ramos)
  VALUES (v_dona, 'Estúdio do Pacote', 'prova-sessao-' || replace(v_dona::text, '-', ''), 'active', ARRAY['barbearia'])
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, plan_status, ramos)
  VALUES (v_fora, 'Outro Estúdio', 'prova-outro-' || replace(v_fora::text, '-', ''), 'active', ARRAY['barbearia'])
  RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT v_outra, v_fora, r::public.member_role FROM unnest(ARRAY['owner']) r;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'), (v_loja, v_gerencia, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_profissional, 'professional');
  INSERT INTO public.professionals (shop_id, name, active, user_id)
  VALUES (v_loja, 'Ana', true, v_profissional) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes)
  VALUES (v_loja, 'Barba', 40, 30) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_loja, 'CLIENTE DO PACOTE', '11900000041', v_cliente, v_cliente) RETURNING id INTO v_ficha;
  INSERT INTO public.service_packages (shop_id, name, total_sessions)
  VALUES (v_loja, 'Dez barbas', 10) RETURNING id INTO v_modelo;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used)
  VALUES (v_loja, v_ficha, v_modelo, 10, 3) RETURNING id INTO v_pac;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() - interval '2 days', now() - interval '47 hours',
          'completed', 0, NULL) RETURNING id INTO v_a; -- marcado pela equipe: sem agendado_por
  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, detalhes)
  VALUES (v_a, v_loja, 'pacote', 'confirmed', 'confirmed', v_ex, 'equipe',
    jsonb_build_object('client_package_id', v_pac, 'sessions_used', 3, 'total_sessions', 10));
  -- reservada como 3ª, atendida como 2ª; o pacote anda depois: o comprovante diz 2
  INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id)
  VALUES (v_pac, 2, v_a);
  UPDATE public.client_packages SET sessions_used = 7 WHERE id = v_pac;
  SET LOCAL session_replication_role = origin;

  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_recepcao] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_sessao_pela_equipe(v_a);
    RESET ROLE;
    IF v_j IS NULL OR v_j->>'sessao' <> '2' OR v_j->>'total' <> '10' OR v_j->>'pacote' <> 'Dez barbas'
       OR v_j->>'servico' <> 'Barba' OR v_j->>'profissional' <> 'Ana' THEN
      RAISE EXCEPTION 'balcão % leu errado: %', v_quem, v_j;
    END IF;
    IF v_j::text ~ 'CLIENTE DO PACOTE|client_package_id|feito_por' THEN
      RAISE EXCEPTION 'o comprovante entregou dado a mais: %', v_j;
    END IF;
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY[v_profissional, v_cliente, v_estranho, v_ex, v_fora] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_sessao_pela_equipe(v_a);
    IF public.brizu_ha_sessao_pela_equipe(v_a) THEN RAISE EXCEPTION '% não é balcão e soube', v_quem; END IF;
    RESET ROLE;
    IF v_j IS NOT NULL THEN RAISE EXCEPTION '% não é balcão e leu', v_quem; END IF;
  END LOOP;

  PERFORM pg_temp.como(v_cliente);
  v_j := public.brizu_minha_sessao(v_a);
  IF public.brizu_minhas_sessoes(ARRAY[v_a]) IS DISTINCT FROM ARRAY[v_a] THEN
    RAISE EXCEPTION 'a lista do cliente não trouxe a sessão';
  END IF;
  RESET ROLE;
  IF v_j IS NULL OR v_j->>'sessao' <> '2' THEN RAISE EXCEPTION 'cliente dono leu errado: %', v_j; END IF;
  -- nenhum papel da equipe lê pela conta, nem quem marcou e saiu
  FOREACH v_quem IN ARRAY ARRAY[v_estranho, v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_ex, v_fora] LOOP
    PERFORM pg_temp.como(v_quem);
    v_j := public.brizu_minha_sessao(v_a);
    IF cardinality(public.brizu_minhas_sessoes(ARRAY[v_a])) <> 0 THEN
      RAISE EXCEPTION '% viu a sessão na lista de outro', v_quem;
    END IF;
    RESET ROLE;
    IF v_j IS NOT NULL THEN RAISE EXCEPTION '% leu a sessão de outro pela conta', v_quem; END IF;
  END LOOP;

  -- o que não gera comprovante, um de cada vez
  FOREACH v_caso IN ARRAY ARRAY['confirmed', 'canceled', 'devolvida', 'com_valor', 'sem_numero', 'com_item'] LOOP
    BEGIN
      SET LOCAL session_replication_role = replica;
      IF v_caso IN ('confirmed', 'canceled') THEN
        UPDATE public.appointments SET status = v_caso::public.appointment_status WHERE id = v_a;
      ELSIF v_caso = 'devolvida' THEN
        INSERT INTO public.appointment_status_history
          (appointment_id, shop_id, evento, de, para, origem, detalhes)
        VALUES (v_a, v_loja, 'pacote_estorno', 'completed', 'completed', 'sistema', '{"devolvida": true}');
      ELSIF v_caso = 'com_valor' THEN
        UPDATE public.appointments SET price = 40 WHERE id = v_a;
      ELSIF v_caso = 'sem_numero' THEN
        DELETE FROM private.sessoes_atendidas_do_pacote WHERE appointment_id = v_a;
      ELSE
        INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, total_cents, closed_at)
        VALUES (v_loja, v_a, v_ficha, 'closed', 1500, now()) RETURNING id INTO v_k;
        INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
        VALUES (v_k, v_loja, 'product', 'Pomada', 1500, 1, 1500);
      END IF;
      SET LOCAL session_replication_role = origin;
      PERFORM pg_temp.como(v_recepcao);
      v_j := public.brizu_sessao_pela_equipe(v_a);
      RESET ROLE;
      IF v_j IS NOT NULL THEN RAISE EXCEPTION 'caso %: não devia haver comprovante', v_caso; END IF;
      PERFORM pg_temp.como(v_cliente);
      v_j := public.brizu_minha_sessao(v_a);
      RESET ROLE;
      IF v_caso <> 'com_item' AND v_j IS NOT NULL THEN RAISE EXCEPTION 'caso %: o cliente leu', v_caso; END IF;
      IF v_caso = 'com_item' THEN
        IF v_j IS NULL OR v_j->>'outros_itens' <> 'true' THEN
          RAISE EXCEPTION 'com produto, o cliente ficou sem o comprovante: %', v_j;
        END IF;
        -- a lista exata de campos: nenhum valor e nenhum nome de item tem onde sair
        IF (SELECT array_agg(c ORDER BY c) FROM jsonb_object_keys(v_j) c) IS DISTINCT FROM ARRAY[
             'cnpj','estabelecimento','fuso','inicio','outros_itens','pacote','profissional','razao_social',
             'servico','sessao','total']::text[] OR v_j::text ~* 'pomada|1500|cents|price' THEN
          RAISE EXCEPTION 'o papel com produto entregou valor ou item: %', v_j;
        END IF;
        -- quem marcou pela própria conta já tem o recibo: não ganha outro papel
        SET LOCAL session_replication_role = replica;
        UPDATE public.appointments SET agendado_por = v_cliente WHERE id = v_a;
        SET LOCAL session_replication_role = origin;
        PERFORM pg_temp.como(v_cliente);
        v_j := public.brizu_minha_sessao(v_a);
        RESET ROLE;
        IF v_j IS NOT NULL THEN RAISE EXCEPTION 'quem tem o recibo ganhou segundo papel'; END IF;
        -- comanda ainda aberta: não há recibo, o balcão tem o comprovante
        SET LOCAL session_replication_role = replica;
        UPDATE public.comandas SET status = 'open', closed_at = NULL WHERE id = v_k;
        SET LOCAL session_replication_role = origin;
        PERFORM pg_temp.como(v_recepcao);
        v_j := public.brizu_sessao_pela_equipe(v_a);
        RESET ROLE;
        IF v_j IS NULL OR v_j->>'outros_itens' <> 'true' THEN RAISE EXCEPTION 'balcão sem papel: %', v_j; END IF;
        SET LOCAL session_replication_role = replica;
        UPDATE public.comandas SET status = 'closed', closed_at = now() WHERE id = v_k;
        SET LOCAL session_replication_role = origin;
      END IF;
      IF v_caso = 'com_item' THEN
        -- com produto junto, o recibo leva a linha do pacote; o profissional não a lê
        PERFORM pg_temp.como(v_gerencia);
        v_j := public.brizu_sessao_da_comanda(v_k);
        RESET ROLE;
        IF v_j IS NULL OR v_j->>'pacote' <> 'Dez barbas' THEN RAISE EXCEPTION 'recibo sem o pacote: %', v_j; END IF;
        PERFORM pg_temp.como(v_profissional);
        v_j := public.brizu_sessao_da_comanda(v_k);
        RESET ROLE;
        IF v_j IS NOT NULL THEN RAISE EXCEPTION 'profissional leu o pacote da comanda'; END IF;
        FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_recepcao] LOOP
          PERFORM pg_temp.como(v_quem);
          v_j := public.brizu_sessao_da_comanda(v_k);
          RESET ROLE;
          IF v_j IS NULL THEN RAISE EXCEPTION 'balcão % sem a linha do pacote', v_quem; END IF;
        END LOOP;
        FOREACH v_quem IN ARRAY ARRAY[v_cliente, v_estranho, v_ex, v_fora] LOOP
          PERFORM pg_temp.como(v_quem);
          v_j := public.brizu_sessao_da_comanda(v_k);
          RESET ROLE;
          IF v_j IS NOT NULL THEN RAISE EXCEPTION '% leu a comanda como balcão', v_quem; END IF;
        END LOOP;
      END IF;
      -- desfaz o caso
      RAISE EXCEPTION USING ERRCODE = 'P0099';
    EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
    END;
  END LOOP;

  IF has_function_privilege('anon', 'public.brizu_minha_sessao(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_minhas_sessoes(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_sessao_pela_equipe(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_ha_sessao_pela_equipe(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_sessao_do_cliente(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_sessao_da_comanda(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_comprovante_de_sessao(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissão sobrando';
  END IF;
END $$;

ROLLBACK;
