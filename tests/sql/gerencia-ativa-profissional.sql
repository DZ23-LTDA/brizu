-- A gerente desativa e reativa profissional, e só isso (20261124003388).
--
-- Como a API vê: session_user = authenticator (dz23_can_write e dz23_within_professional_limit liberam
-- session_user postgres, e o teste passaria sem provar nada). Prova:
--   * dona, sócia e gerente mudam a situação; recepção, profissional, gerente de OUTRA loja e a conta sem
--     sessão recebem recusa, e nada muda;
--   * a gerente continua sem escrita direta em professionals (UPDATE muda zero linhas);
--   * com o plano vencido, desativa e não reativa (20261124003389); suspenso pela plataforma, recusa os dois;
--   * reativar acima do limite do plano recusa; desativar segue livre; abaixo do limite, reativa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- chama a função como a pessoa e devolve 'ok' ou a mensagem da recusa
CREATE FUNCTION pg_temp.muda_como(_uid uuid, _loja uuid, _prof uuid, _ativo boolean)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v text := 'ok';
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'authenticated')
         ELSE json_build_object('sub', _uid, 'role', 'authenticated') END::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.brizu_ativar_profissional(_loja, _prof, _ativo);
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
    v := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

-- a escrita direta da tabela, como a pessoa: quantas linhas mudou
CREATE FUNCTION pg_temp.escreve_direto(_uid uuid, _prof uuid)
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  v int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  UPDATE public.professionals SET commission_pct = 99, active = false WHERE id = _prof;
  GET DIAGNOSTICS v = ROW_COUNT;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof_conta constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_gerente2 constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid;
  v_ana uuid; v_beto uuid; v_de_fora uuid;
  v_quem uuid; v_limite int;
  v_res text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-3388-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_gerente, v_recepcao, v_prof_conta, v_dona2, v_gerente2]) u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3388 A', 'prova-3388-a-' || replace(v_dona::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova 3388 B', 'prova-3388-b-' || replace(v_dona2::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'admin'), (v_loja, v_gerente, 'manager'), (v_loja, v_recepcao, 'reception'),
    (v_loja, v_prof_conta, 'professional'), (v_loja2, v_gerente2, 'manager');
  INSERT INTO public.professionals (shop_id, name, active, commission_pct) VALUES (v_loja, 'Ana 3388', true, 40) RETURNING id INTO v_ana;
  INSERT INTO public.professionals (shop_id, name, active, commission_pct) VALUES (v_loja, 'Beto 3388', true, 40) RETURNING id INTO v_beto;
  INSERT INTO public.professionals (shop_id, name, active, commission_pct) VALUES (v_loja2, 'Caio 3388', true, 40) RETURNING id INTO v_de_fora;
  SET LOCAL session_replication_role = origin;

  -- quem pode: desativa, repete (sem erro) e reativa
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_gerente] LOOP
    v_res := concat_ws(',', pg_temp.muda_como(v_quem, v_loja, v_ana, false), pg_temp.muda_como(v_quem, v_loja, v_ana, false));
    IF v_res <> 'ok,ok' OR (SELECT active FROM public.professionals WHERE id = v_ana) THEN
      RAISE EXCEPTION 'dona, sócia e gerente deviam desativar: %', v_res;
    END IF;
    v_res := pg_temp.muda_como(v_quem, v_loja, v_ana, true);
    IF v_res <> 'ok' OR NOT (SELECT active FROM public.professionals WHERE id = v_ana) THEN
      RAISE EXCEPTION 'dona, sócia e gerente deviam reativar: %', v_res;
    END IF;
  END LOOP;

  -- quem não pode
  FOREACH v_quem IN ARRAY ARRAY[v_recepcao, v_prof_conta, v_dona2, v_gerente2, NULL::uuid] LOOP
    v_res := pg_temp.muda_como(v_quem, v_loja, v_ana, false);
    IF v_res <> 'forbidden' THEN RAISE EXCEPTION 'recusa esperada, veio %', v_res; END IF;
  END LOOP;
  -- a gerente desta loja com um profissional de outra
  v_res := pg_temp.muda_como(v_gerente, v_loja, v_de_fora, false);
  IF v_res <> 'forbidden' THEN RAISE EXCEPTION 'a gerente mexeu em profissional de outra loja: %', v_res; END IF;
  IF pg_temp.escreve_direto(v_gerente, v_ana) <> 0 THEN
    RAISE EXCEPTION 'a gerente ganhou escrita direta em professionals';
  END IF;
  IF (SELECT count(*) FROM public.professionals
       WHERE id IN (v_ana, v_beto, v_de_fora) AND active AND commission_pct = 40) <> 3 THEN
    RAISE EXCEPTION 'uma tentativa recusada mudou profissional';
  END IF;

  -- plano vencido (20261124003389): desativa, e não reativa
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '1 day' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  v_res := concat_ws(',', pg_temp.muda_como(v_gerente, v_loja, v_ana, false), pg_temp.muda_como(v_gerente, v_loja, v_ana, true));
  IF v_res <> 'ok,LOJA_SOMENTE_LEITURA' OR (SELECT active FROM public.professionals WHERE id = v_ana) THEN
    RAISE EXCEPTION 'com o plano vencido devia só desativar, veio %', v_res;
  END IF;
  -- suspenso pela plataforma: nem uma coisa nem outra
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  v_res := concat_ws(',', pg_temp.muda_como(v_gerente, v_loja, v_beto, false), pg_temp.muda_como(v_gerente, v_loja, v_ana, true));
  IF v_res <> 'LOJA_SOMENTE_LEITURA,LOJA_SOMENTE_LEITURA'
     OR NOT (SELECT active FROM public.professionals WHERE id = v_beto) THEN
    RAISE EXCEPTION 'suspenso devia recusar os dois, veio %', v_res;
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = NULL WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;

  -- plano pago com limite de 1 profissional ativo (o menor plano)
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET plan = 'starter', plan_status = 'active', trial_ends_at = NULL,
         plan_expires_at = now() + interval '30 days' WHERE id = v_loja;
  UPDATE public.professionals SET active = false WHERE id = v_ana;
  SET LOCAL session_replication_role = origin;
  v_limite := private.brizu_teto_de_profissionais(v_loja);
  IF v_limite IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'arranjo errado: o limite devia ser 1, é %', v_limite; END IF;
  v_res := pg_temp.muda_como(v_gerente, v_loja, v_ana, true);
  IF v_res <> 'LIMITE_DE_PROFISSIONAIS' OR (SELECT active FROM public.professionals WHERE id = v_ana) THEN
    RAISE EXCEPTION 'reativar acima do limite do plano devia recusar, veio %', v_res;
  END IF;
  v_res := concat_ws(',', pg_temp.muda_como(v_gerente, v_loja, v_beto, false), pg_temp.muda_como(v_gerente, v_loja, v_ana, true));
  IF v_res <> 'ok,ok' OR NOT (SELECT active FROM public.professionals WHERE id = v_ana) THEN
    RAISE EXCEPTION 'com vaga no plano devia trocar um pelo outro, veio %', v_res;
  END IF;

  RAISE NOTICE 'gerencia-ativa-profissional OK';
END $$;

ROLLBACK;
