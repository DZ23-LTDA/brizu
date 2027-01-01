-- Reserva da compensação da Evolution (migrações 20261124002060 e 20261124002090) no banco EM
-- VIGOR. O teste TS (tests/unit/evolution-instance-self-heal.test.ts) modela a
-- função; aqui ela é EXECUTADA:
--   (a) lease ainda da tentativa (token, geração e nome certos, no prazo):
--       autoriza, mantém a geração e fixa o prazo em now() + segundos (teto
--       curto, mesmo com claim de 120 s); token, geração OU nome errados: nega;
--   (b) DELETE concluído do MESMO nome (absent, sem lease vivo, loja sem
--       vínculo; outro nome nega com nome_diferente): autoriza e
--       toma um lease "absent" próprio (geração nova, o token da tentativa);
--       enquanto ele vale, claim "present" é recusado; liberar com a geração
--       devolvida solta o lease e mantém "absent";
--   - geração "present" nova (outra operação viva ou já finalizada): nega e não
--     mexe em nada; loja com vínculo e intenção absent (DELETE pendente): nega;
--   - sem operação da loja: nega; entrada inválida: 22023;
--   - a operação de OUTRA loja fica intacta; só o servidor (service_role) executa.
-- Cria os próprios dados e confere a limpeza depois do ROLLBACK.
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
  v_tok constant uuid := gen_random_uuid();
  v_tok_del constant uuid := gen_random_uuid();
  v_tok_novo constant uuid := gen_random_uuid();
  v_tok2 constant uuid := gen_random_uuid();
  v_ger bigint;
  v_res jsonb;
  v_prazo timestamptz;
  v_outra jsonb;
  v_papel text;
  v_ok boolean;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-compensacao-evolution-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-compensacao-evolution-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova compensação evolution', 'prova-compensacao-evolution-' || replace(v_dona::text, '-', ''), 'prova-comp-1')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova compensação evolution (outra)', 'prova-compensacao-evolution-' || replace(v_dona2::text, '-', ''), 'prova-comp-2')
  RETURNING id INTO v_loja2;
  SET LOCAL session_replication_role = origin;

  -- sem operação da loja: nega
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, 1, 'prova-comp-1');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'sem_operacao' THEN
    RAISE EXCEPTION 'sem operação deveria negar: %', v_res;
  END IF;

  -- entrada inválida (nome vazio; prorrogação acima do teto de 60 s): 22023
  BEGIN
    PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, 1, '  ');
    RAISE EXCEPTION 'nome vazio deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, 1, 'prova-comp-1', 61);
    RAISE EXCEPTION 'prorrogação acima do teto deveria ser recusada';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, 1, 'prova-comp-1', NULL);
    RAISE EXCEPTION 'prorrogação nula deveria ser recusada';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- operação da outra loja, que tem de ficar intacta
  v_res := public.claim_evolution_instance_operation(v_loja2, 'present', 'prova-comp-2', v_tok2, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da outra loja falhou: %', v_res; END IF;
  SELECT to_jsonb(l) INTO v_outra FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2;

  -- (a) tentativa "present" com o lease vivo (claim de 120 s, como o servidor)
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-comp-1', v_tok, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da tentativa falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  -- token errado, geração errada: nega e não mexe
  v_res := public.evolution_reservar_compensacao(v_loja, gen_random_uuid(), v_ger, 'prova-comp-1');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'outra_operacao_em_curso' THEN
    RAISE EXCEPTION 'token alheio deveria negar: %', v_res;
  END IF;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger + 1, 'prova-comp-1');
  IF (v_res ->> 'pode_apagar')::boolean THEN RAISE EXCEPTION 'geração errada deveria negar: %', v_res; END IF;
  -- lease certo, mas OUTRO nome de instância: nega
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-comp-outro');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'nome_diferente' THEN
    RAISE EXCEPTION 'nome diferente deveria negar: %', v_res;
  END IF;
  -- certo: autoriza com a mesma geração, e o prazo vira now() + 30 s (teto
  -- absoluto: os 120 s do claim NÃO ficam valendo)
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-comp-1', 30);
  IF NOT (v_res ->> 'pode_apagar')::boolean OR (v_res ->> 'generation')::bigint <> v_ger
     OR v_res ->> 'caso' <> 'lease_proprio' THEN
    RAISE EXCEPTION 'lease próprio deveria autorizar com a mesma geração: %', v_res;
  END IF;
  SELECT lease_expires_at INTO v_prazo FROM public.evolution_instance_operation_leases
   WHERE shop_id = v_loja AND lease_token = v_tok AND generation = v_ger;
  IF v_prazo IS NULL OR v_prazo <= now() OR v_prazo > now() + interval '30 seconds' THEN
    RAISE EXCEPTION 'o prazo do lease deveria ser now() + 30 s, com teto curto: %', v_prazo;
  END IF;
  -- enquanto vale, nenhuma geração "present" nova entra
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-comp-1', v_tok_novo, 120);
  IF (v_res ->> 'claimed')::boolean THEN RAISE EXCEPTION 'present novo deveria ser recusado: %', v_res; END IF;
  -- lease vencido mas INTOCADO (ninguém o tomou: mesmo token e geração) ainda é
  -- desta tentativa: autoriza (20261124002090; antes negava com lease_vencido)
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() - interval '1 second'
   WHERE shop_id = v_loja;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-comp-1');
  IF NOT (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'caso' <> 'lease_proprio' THEN
    RAISE EXCEPTION 'lease vencido e intocado deveria autorizar: %', v_res;
  END IF;
  -- a pendência que a reserva grava é provada em evolution-compensacao-pendente.sql;
  -- aqui ela sai, para a prova seguir com as gerações novas
  UPDATE public.evolution_instance_operation_leases SET lease_token = NULL, lease_expires_at = NULL
   WHERE shop_id = v_loja;
  DELETE FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;

  -- uma geração "present" nova tomou a loja (já finalizada, sem lease): nega
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-comp-1', v_tok_novo, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da geração nova falhou: %', v_res; END IF;
  v_res := public.finalize_evolution_instance_operation(v_loja, 'present', 'prova-comp-1', v_tok_novo,
                                                        (v_res ->> 'generation')::bigint);
  IF v_res ->> 'completed' <> 'true' THEN RAISE EXCEPTION 'finalize da geração nova falhou: %', v_res; END IF;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-comp-1');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'nova_geracao_present' THEN
    RAISE EXCEPTION 'geração present nova deveria negar: %', v_res;
  END IF;

  -- DELETE pendente (absent com a loja ainda vinculada): nega
  v_res := public.claim_evolution_instance_operation(v_loja, 'absent', 'prova-comp-1', v_tok_del, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim do delete falhou: %', v_res; END IF;
  UPDATE public.evolution_instance_operation_leases SET lease_token = NULL, lease_expires_at = NULL
   WHERE shop_id = v_loja;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-comp-1');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'vinculo_presente' THEN
    RAISE EXCEPTION 'delete pendente deveria negar: %', v_res;
  END IF;

  -- (b) DELETE concluído PELO CAMINHO REAL (claim absent → finalize absent com o
  -- nome apagado, como deleteEvolutionInstance): autoriza e toma lease absent próprio
  v_res := public.claim_evolution_instance_operation(v_loja, 'absent', 'prova-comp-1', v_tok_del, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim do delete real falhou: %', v_res; END IF;
  v_res := public.finalize_evolution_instance_operation(v_loja, 'absent', 'prova-comp-1', v_tok_del,
                                                        (v_res ->> 'generation')::bigint);
  IF v_res ->> 'completed' <> 'true' THEN RAISE EXCEPTION 'finalize do delete real falhou: %', v_res; END IF;
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND whatsapp_instance_name IS NOT NULL) THEN
    RAISE EXCEPTION 'o finalize do delete deveria desvincular a loja';
  END IF;
  SELECT generation INTO v_ger FROM public.evolution_instance_operation_leases WHERE shop_id = v_loja;
  -- ...mas só para o nome que o DELETE apagou: outro nome nega e não mexe em nada
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, 1, 'prova-comp-outro');
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'nome_diferente' THEN
    RAISE EXCEPTION 'DELETE de outro nome deveria negar: %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                  WHERE shop_id = v_loja AND generation = v_ger AND lease_token IS NULL) THEN
    RAISE EXCEPTION 'a negação por nome não deveria mexer na operação';
  END IF;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, 1, 'prova-comp-1', 60);
  IF NOT (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'caso' <> 'apos_delete'
     OR (v_res ->> 'generation')::bigint <> v_ger + 1 THEN
    RAISE EXCEPTION 'depois do delete deveria autorizar com geração nova: %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                  WHERE shop_id = v_loja AND desired_state = 'absent' AND lease_token = v_tok
                    AND generation = v_ger + 1 AND lease_expires_at > now()) THEN
    RAISE EXCEPTION 'a compensação deveria segurar um lease absent próprio';
  END IF;
  -- enquanto ele vale, "present" é recusado
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-comp-1', v_tok_novo, 120);
  IF (v_res ->> 'claimed')::boolean THEN RAISE EXCEPTION 'present durante a compensação deveria ser recusado: %', v_res; END IF;
  -- liberar com a geração devolvida solta o lease e mantém absent
  v_res := public.release_evolution_instance_operation(v_loja, v_tok, v_ger + 1);
  IF NOT (v_res ->> 'released')::boolean OR v_res ->> 'desired_state' <> 'absent' THEN
    RAISE EXCEPTION 'liberar a compensação deveria soltar o lease: %', v_res;
  END IF;

  -- a outra loja ficou intacta
  IF (SELECT to_jsonb(l) FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2) IS DISTINCT FROM v_outra THEN
    RAISE EXCEPTION 'a operação da outra loja foi alterada';
  END IF;

  -- só o servidor executa
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel, 'public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer)', 'EXECUTE') THEN
      RAISE EXCEPTION '% não deveria executar evolution_reservar_compensacao', v_papel;
    END IF;
  END LOOP;
  v_ok := has_function_privilege('service_role', 'public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer)', 'EXECUTE');
  IF NOT v_ok THEN RAISE EXCEPTION 'service_role deveria executar evolution_reservar_compensacao'; END IF;

  RAISE NOTICE 'reserva da compensação Evolution OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-compensacao-evolution-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-compensacao-evolution-%') THEN
    RAISE EXCEPTION 'a prova da compensação Evolution deixou dados para trás';
  END IF;
END $$;
