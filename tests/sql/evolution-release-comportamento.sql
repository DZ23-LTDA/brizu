-- Liberação da operação da instância Evolution no banco EM VIGOR (correção 11,
-- item 3). O teste TS (tests/unit/evolution-instance-self-heal.test.ts) modela
-- a função; aqui ela é EXECUTADA. Complementa
-- tests/sql/evolution-operation-assertions.sql (claim, finalize e o probe de
-- status), que não cobre release_evolution_instance_operation:
--   - sem operação da loja: nada a liberar;
--   - token OU geração errados: não libera e não mexe em nada;
--   - token e geração certos: libera (sem token nem prazo) e mantém a intenção;
--   - liberar um "disconnecting": volta a "present" se a loja ainda tem
--     instância, ou vira "absent" se não tem;
--   - finalize de um "disconnecting" com o vínculo trocado no meio: 40001,
--     loja intacta e operação mantida (a guarda real do servidor);
--   - a operação de OUTRA loja fica intacta;
--   - só o servidor (service_role) executa.
-- Cria os próprios dados (serve para o banco descartável do CI, que começa
-- vazio) e confere a limpeza depois do ROLLBACK.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_loja uuid;
  v_loja2 uuid;
  v_token constant uuid := gen_random_uuid();
  v_token2 constant uuid := gen_random_uuid();
  v_ger bigint;
  v_ger2 bigint;
  v_res jsonb;
  r record;
  v_outra jsonb;
  v_papel text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-release-evolution-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-release-evolution-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova release evolution', 'prova-release-evolution-' || replace(v_dona::text, '-', ''), 'prova-inst-1')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova release evolution (outra)', 'prova-release-evolution-' || replace(v_dona2::text, '-', ''), 'prova-inst-2')
  RETURNING id INTO v_loja2;
  SET LOCAL session_replication_role = origin;

  -- sem operação da loja: nada a liberar
  v_res := public.release_evolution_instance_operation(v_loja, v_token, 1);
  IF v_res IS DISTINCT FROM jsonb_build_object('released', false, 'desired_state', null, 'generation', null) THEN
    RAISE EXCEPTION 'sem operação, liberar deveria devolver nada: %', v_res;
  END IF;

  -- uma operação "present" em cada loja
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-inst-1', v_token, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da loja 1 falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  v_res := public.claim_evolution_instance_operation(v_loja2, 'present', 'prova-inst-2', v_token2, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da loja 2 falhou: %', v_res; END IF;
  v_ger2 := (v_res ->> 'generation')::bigint;
  SELECT to_jsonb(l) INTO v_outra FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2;
  IF v_outra IS NULL THEN RAISE EXCEPTION 'a outra loja deveria ter a sua operação'; END IF;

  -- token errado e geração errada: não libera nem mexe
  FOR r IN SELECT * FROM (VALUES (gen_random_uuid(), v_ger), (v_token, v_ger + 1)) AS x(tok, ger) LOOP
    v_res := public.release_evolution_instance_operation(v_loja, r.tok, r.ger);
    IF (v_res ->> 'released')::boolean
       OR NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                       WHERE shop_id = v_loja AND lease_token = v_token AND lease_expires_at IS NOT NULL) THEN
      RAISE EXCEPTION 'liberar com token ou geração errados não pode valer: %', v_res;
    END IF;
  END LOOP;

  -- certo: libera, sem token nem prazo, intenção mantida
  v_res := public.release_evolution_instance_operation(v_loja, v_token, v_ger);
  SELECT * INTO r FROM public.evolution_instance_operation_leases WHERE shop_id = v_loja;
  IF NOT (v_res ->> 'released')::boolean OR v_res ->> 'desired_state' <> 'present'
     OR r.lease_token IS NOT NULL OR r.lease_expires_at IS NOT NULL OR r.desired_state <> 'present' THEN
    RAISE EXCEPTION 'liberar com token e geração certos deveria soltar mantendo present: % / %', v_res, row_to_json(r);
  END IF;
  -- liberar de novo com o mesmo token: já não é dono
  IF (public.release_evolution_instance_operation(v_loja, v_token, v_ger) ->> 'released')::boolean THEN
    RAISE EXCEPTION 'liberar duas vezes não pode valer';
  END IF;

  -- "disconnecting" com a instância ainda na loja: volta a "present"
  v_res := public.claim_evolution_instance_operation(v_loja, 'disconnecting', 'prova-inst-1', v_token, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim disconnecting falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  v_res := public.release_evolution_instance_operation(v_loja, v_token, v_ger);
  IF NOT (v_res ->> 'released')::boolean OR v_res ->> 'desired_state' <> 'present' THEN
    RAISE EXCEPTION 'liberar disconnecting com instância deveria voltar a present: %', v_res;
  END IF;

  -- finalize de um "disconnecting" com o vínculo TROCADO no meio (outro
  -- processo publicou outra instância): recusa com 40001, a loja fica como
  -- está e a operação continua desta tentativa (só o release a solta)
  v_res := public.claim_evolution_instance_operation(v_loja, 'disconnecting', 'prova-inst-1', v_token, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim disconnecting (vínculo) falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET whatsapp_instance_name = 'prova-inst-1-nova', whatsapp_status = 'connected' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  BEGIN
    v_res := public.finalize_evolution_instance_operation(v_loja, 'disconnecting', 'prova-inst-1', v_token, v_ger);
    RAISE EXCEPTION 'finalize com vínculo trocado deveria falhar: %', v_res;
  EXCEPTION WHEN SQLSTATE '40001' THEN
    NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja
                  AND whatsapp_instance_name = 'prova-inst-1-nova' AND whatsapp_status = 'connected')
     OR NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                     WHERE shop_id = v_loja AND lease_token = v_token AND generation = v_ger
                       AND desired_state = 'disconnecting') THEN
    RAISE EXCEPTION 'finalize recusado não pode mexer na loja nem soltar a operação';
  END IF;
  -- com o vínculo certo (o nome novo), o mesmo finalize vale
  v_res := public.finalize_evolution_instance_operation(v_loja, 'disconnecting', 'prova-inst-1-nova', v_token, v_ger);
  IF NOT (v_res ->> 'completed')::boolean
     OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND whatsapp_status = 'disconnected') THEN
    RAISE EXCEPTION 'finalize com o vínculo certo deveria desconectar: %', v_res;
  END IF;

  -- "disconnecting" e a loja já sem instância: vira "absent"
  v_res := public.claim_evolution_instance_operation(v_loja, 'disconnecting', 'prova-inst-1-nova', v_token, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim disconnecting (2) falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET whatsapp_instance_name = NULL WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  v_res := public.release_evolution_instance_operation(v_loja, v_token, v_ger);
  IF NOT (v_res ->> 'released')::boolean OR v_res ->> 'desired_state' <> 'absent' THEN
    RAISE EXCEPTION 'liberar disconnecting sem instância deveria virar absent: %', v_res;
  END IF;

  -- a operação da OUTRA loja ficou intacta
  IF (SELECT to_jsonb(l) FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2)
     IS DISTINCT FROM v_outra THEN
    RAISE EXCEPTION 'a operação da outra loja foi alterada';
  END IF;

  -- só o servidor executa
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel, 'public.release_evolution_instance_operation(uuid, uuid, bigint)', 'EXECUTE') THEN
      RAISE EXCEPTION '% não pode executar release_evolution_instance_operation', v_papel;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.release_evolution_instance_operation(uuid, uuid, bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role deveria executar release_evolution_instance_operation';
  END IF;

  RAISE NOTICE 'liberação da operação Evolution (comportamento) OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-release-evolution-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-release-evolution-%') THEN
    RAISE EXCEPTION 'a prova da liberação Evolution deixou dados para trás';
  END IF;
END $$;
