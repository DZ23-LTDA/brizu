-- Compensação pendente persistente da Evolution (migração 20261124002090) no
-- banco EM VIGOR:
--   - a reserva autorizada grava a pendência ANTES do delete (pode concluir já,
--     só na primeira vez); a renovação marca a quarentena;
--   - com pendência, claim "present" é recusado (compensation_pending), mesmo
--     sem lease vivo; "absent" segue permitido;
--   - conclusão: só com o lease da operação (token e geração); imediata só para
--     a pendência gravada por esta mesma geração sem renovação; senão só depois
--     de 120 s do último delete (solta o lease e mantém a pendência);
--   - reconciliação: lease próprio (geração nova, o nome pendente), recusada com
--     operação viva ou sem pendência; o token antigo deixa de valer; a
--     renovação da reconciliação recomeça a quarentena;
--   - caso (c): DELETE do mesmo nome em curso preempta a tentativa: nada é
--     apagado, a pendência fica gravada e bloqueia "present" depois do delete;
--   - prazo de abandono (24 h): baixa só com a quarentena; o nome abandonado é
--     APOSENTADO (loja desvinculada, "present" e a reserva o recusam) e a
--     próxima conexão recebe um nome novo (evolution_nome_instancia);
--   - a lista da rotina, entradas inválidas (22023), permissões e a outra loja.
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
  v_tok uuid;
  v_rec uuid;
  v_ger bigint;
  v_res jsonb;
  v_pend record;
  v_outra jsonb;
  v_papel text;
  v_fn text;
  v_n integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-compensacao-pendente-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-compensacao-pendente-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova compensação pendente', 'prova-compensacao-pendente-' || replace(v_dona::text, '-', ''), NULL)
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, whatsapp_instance_name)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova compensação pendente (outra)', 'prova-compensacao-pendente-' || replace(v_dona2::text, '-', ''), 'prova-pend-2')
  RETURNING id INTO v_loja2;
  SET LOCAL session_replication_role = origin;

  -- operação da outra loja, que tem de ficar intacta
  v_res := public.claim_evolution_instance_operation(v_loja2, 'present', 'prova-pend-2', gen_random_uuid(), 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da outra loja falhou: %', v_res; END IF;
  SELECT to_jsonb(l) INTO v_outra FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2;

  -- 1. tentativa que falha: a reserva grava a pendência antes do delete
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim da tentativa falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  IF EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'o claim não deveria gravar pendência';
  END IF;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  IF NOT (v_res ->> 'pode_apagar')::boolean THEN RAISE EXCEPTION 'reserva deveria autorizar: %', v_res; END IF;
  SELECT * INTO v_pend FROM private.evolution_compensacao_pendente
   WHERE shop_id = v_loja AND instance_name = 'prova-pend-1';
  IF NOT FOUND OR NOT v_pend.pode_concluir_ja OR v_pend.generation <> v_ger
     OR v_pend.ultimo_delete_em < now() - interval '1 second' THEN
    RAISE EXCEPTION 'a reserva deveria gravar a pendência (pode concluir já, geração %): %', v_ger, v_pend;
  END IF;

  -- token alheio com a geração CERTA, lease vencido: não é o lease desta
  -- tentativa (o caso (a) exige o mesmo token), nega e não grava nada novo
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() - interval '1 second'
   WHERE shop_id = v_loja;
  v_res := public.evolution_reservar_compensacao(v_loja, gen_random_uuid(), v_ger, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean THEN
    RAISE EXCEPTION 'token alheio com a geração certa não autoriza: %', v_res;
  END IF;
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() + interval '60 seconds'
   WHERE shop_id = v_loja;

  -- 2. conclusão com token ou geração alheios: nada muda
  v_res := public.evolution_compensacao_concluir(v_loja, gen_random_uuid(), v_ger, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean OR v_res ->> 'motivo' <> 'lease_perdido' THEN
    RAISE EXCEPTION 'token alheio não conclui: %', v_res;
  END IF;
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger + 1, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean THEN RAISE EXCEPTION 'geração alheia não conclui: %', v_res; END IF;
  -- dona do lease, mas com OUTRO nome: não dá baixa em pendência de nome alheio
  INSERT INTO private.evolution_compensacao_pendente (shop_id, instance_name, generation)
  VALUES (v_loja, 'prova-pend-x', v_ger);
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger, 'prova-pend-x');
  IF (v_res ->> 'concluida')::boolean OR v_res ->> 'motivo' <> 'lease_perdido'
     OR NOT EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente
                     WHERE shop_id = v_loja AND instance_name = 'prova-pend-x') THEN
    RAISE EXCEPTION 'nome alheio não conclui: %', v_res;
  END IF;
  DELETE FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja AND instance_name = 'prova-pend-x';
  IF NOT EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja)
     OR NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                     WHERE shop_id = v_loja AND lease_token = v_tok) THEN
    RAISE EXCEPTION 'a conclusão alheia não deveria mexer em nada';
  END IF;

  -- 3. com pendência e SEM lease vivo, "present" é recusado; "absent" não
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() - interval '1 second'
   WHERE shop_id = v_loja;
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', gen_random_uuid(), 120);
  IF (v_res ->> 'claimed')::boolean OR v_res ->> 'reason' <> 'compensation_pending' THEN
    RAISE EXCEPTION 'present com pendência deveria ser recusado: %', v_res;
  END IF;
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() + interval '60 seconds'
   WHERE shop_id = v_loja;

  -- 4. primeiro delete conclusivo: conclui já, solta o lease e libera "present"
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger, 'prova-pend-1');
  IF NOT (v_res ->> 'concluida')::boolean OR NOT (v_res ->> 'liberado')::boolean THEN
    RAISE EXCEPTION 'primeiro delete conclusivo deveria concluir já: %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                 WHERE shop_id = v_loja AND lease_token IS NOT NULL) THEN
    RAISE EXCEPTION 'a conclusão deveria apagar a pendência e soltar o lease';
  END IF;

  -- 5. resultado incerto: a renovação (segunda reserva) marca a quarentena
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'claim depois da conclusão falhou: %', v_res; END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  UPDATE private.evolution_compensacao_pendente SET ultimo_delete_em = now() - interval '10 minutes'
   WHERE shop_id = v_loja;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  IF NOT (v_res ->> 'pode_apagar')::boolean THEN RAISE EXCEPTION 'renovação deveria autorizar: %', v_res; END IF;
  SELECT * INTO v_pend FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;
  IF v_pend.pode_concluir_ja OR v_pend.ultimo_delete_em < now() - interval '1 second' THEN
    RAISE EXCEPTION 'a renovação deveria marcar quarentena e recomeçar o relógio: %', v_pend;
  END IF;
  -- dentro da quarentena: solta o lease, mantém a pendência, "present" segue recusado
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean OR NOT (v_res ->> 'liberado')::boolean
     OR v_res ->> 'motivo' <> 'quarentena' OR (v_res ->> 'liberar_em')::timestamptz < now() + interval '110 seconds' THEN
    RAISE EXCEPTION 'dentro da quarentena só solta o lease: %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a pendência deveria ficar durante a quarentena';
  END IF;
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', gen_random_uuid(), 120);
  IF v_res ->> 'reason' IS DISTINCT FROM 'compensation_pending' THEN
    RAISE EXCEPTION 'present na quarentena deveria ser recusado: %', v_res;
  END IF;

  -- 6. reconciliação: lease próprio para o nome pendente, geração nova
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  IF NOT (v_res ->> 'iniciada')::boolean OR v_res ->> 'instance_name' <> 'prova-pend-1'
     OR (v_res ->> 'generation')::bigint <> v_ger + 1 THEN
    RAISE EXCEPTION 'a reconciliação deveria começar com geração nova: %', v_res;
  END IF;
  -- operação viva: segunda reconciliação recusada
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, gen_random_uuid(), 60);
  IF (v_res ->> 'iniciada')::boolean OR v_res ->> 'motivo' <> 'operacao_em_curso' THEN
    RAISE EXCEPTION 'reconciliação com operação viva deveria ser recusada: %', v_res;
  END IF;
  -- o token da tentativa antiga já não renova nem conclui
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean THEN RAISE EXCEPTION 'token antigo não deveria renovar: %', v_res; END IF;
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean THEN RAISE EXCEPTION 'token antigo não deveria concluir: %', v_res; END IF;
  -- a pendência anterior (geração antiga, pode_concluir_ja falso) não conclui já
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, v_ger + 1, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean OR v_res ->> 'motivo' <> 'quarentena' THEN
    RAISE EXCEPTION 'reconciliação dentro da quarentena não conclui: %', v_res;
  END IF;
  SELECT tentativas INTO v_n FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;
  IF v_n <> 1 THEN RAISE EXCEPTION 'a reconciliação deveria contar a tentativa: %', v_n; END IF;
  -- quarentena cumprida: a reconciliação seguinte conclui
  UPDATE private.evolution_compensacao_pendente SET ultimo_delete_em = now() - interval '121 seconds'
   WHERE shop_id = v_loja;
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  v_ger := (v_res ->> 'generation')::bigint;
  -- instância viva: a renovação da reconciliação (caso (a)) registra o novo delete
  v_res := public.evolution_reservar_compensacao(v_loja, v_rec, v_ger, 'prova-pend-1', 60);
  IF NOT (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'caso' <> 'lease_proprio' THEN
    RAISE EXCEPTION 'a reconciliação deveria renovar o próprio lease: %', v_res;
  END IF;
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, v_ger, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean THEN
    RAISE EXCEPTION 'o delete da reconciliação recomeça a quarentena: %', v_res;
  END IF;
  UPDATE private.evolution_compensacao_pendente SET ultimo_delete_em = now() - interval '121 seconds'
   WHERE shop_id = v_loja;
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, (v_res ->> 'generation')::bigint, 'prova-pend-1');
  IF NOT (v_res ->> 'concluida')::boolean THEN
    RAISE EXCEPTION 'quarentena cumprida e ausência confirmada deveria concluir: %', v_res;
  END IF;
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, gen_random_uuid(), 60);
  IF (v_res ->> 'iniciada')::boolean OR v_res ->> 'motivo' <> 'sem_pendencia' THEN
    RAISE EXCEPTION 'sem pendência não há reconciliação: %', v_res;
  END IF;

  -- 7. processo morreu depois da reserva (pode concluir já, geração G): a
  -- reconciliação (geração G+1) NÃO conclui já, mesmo com o 404
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  v_ger := (v_res ->> 'generation')::bigint;
  PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 15);
  UPDATE public.evolution_instance_operation_leases SET lease_expires_at = now() - interval '1 second'
   WHERE shop_id = v_loja;
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, (v_res ->> 'generation')::bigint, 'prova-pend-1');
  IF (v_res ->> 'concluida')::boolean THEN
    RAISE EXCEPTION 'pendência de outra geração só conclui depois da quarentena: %', v_res;
  END IF;
  DELETE FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;

  -- 8. caso (c): um DELETE do mesmo nome preempta a tentativa em voo
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  v_ger := (v_res ->> 'generation')::bigint;
  v_res := public.finalize_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, v_ger);
  IF v_res ->> 'completed' <> 'true' THEN RAISE EXCEPTION 'finalize da tentativa falhou: %', v_res; END IF;
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  v_ger := (v_res ->> 'generation')::bigint;
  v_rec := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'absent', 'prova-pend-1', v_rec, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'o DELETE deveria preemptar: %', v_res; END IF;
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'pendente_registrada' THEN
    RAISE EXCEPTION 'DELETE em curso: não apaga, registra a pendência: %', v_res;
  END IF;
  SELECT * INTO v_pend FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;
  IF NOT FOUND OR v_pend.pode_concluir_ja THEN
    RAISE EXCEPTION 'a pendência do caso (c) nunca conclui já: %', v_pend;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                  WHERE shop_id = v_loja AND lease_token = v_rec AND desired_state = 'absent') THEN
    RAISE EXCEPTION 'o caso (c) não deveria mexer no lease do DELETE';
  END IF;
  v_res := public.finalize_evolution_instance_operation(v_loja, 'absent', 'prova-pend-1', v_rec,
             (SELECT generation FROM public.evolution_instance_operation_leases WHERE shop_id = v_loja));
  IF v_res ->> 'completed' <> 'true' THEN RAISE EXCEPTION 'finalize do DELETE falhou: %', v_res; END IF;
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', gen_random_uuid(), 120);
  IF v_res ->> 'reason' IS DISTINCT FROM 'compensation_pending' THEN
    RAISE EXCEPTION 'depois do DELETE, present segue recusado até reconciliar: %', v_res;
  END IF;
  -- um DELETE de OUTRO nome em curso não registra nada
  DELETE FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja;
  v_res := public.claim_evolution_instance_operation(v_loja, 'absent', 'prova-pend-x', gen_random_uuid(), 120);
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'outra_operacao_em_curso'
     OR EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'DELETE de outro nome não registra pendência: %', v_res;
  END IF;

  -- 8b. prazo de abandono (24 h desde a criação): antes dele, abandonar não dá
  -- baixa; depois, só com a quarentena cumprida desde o último delete
  DELETE FROM public.evolution_instance_operation_leases WHERE shop_id = v_loja;
  UPDATE public.shops SET whatsapp_instance_name = NULL WHERE id = v_loja;
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', v_tok, 120);
  v_ger := (v_res ->> 'generation')::bigint;
  PERFORM public.evolution_reservar_compensacao(v_loja, v_tok, v_ger, 'prova-pend-1', 60);
  UPDATE private.evolution_compensacao_pendente
     SET ultimo_delete_em = now() - interval '10 minutes', pode_concluir_ja = false
   WHERE shop_id = v_loja;
  v_res := public.evolution_compensacao_concluir(v_loja, v_tok, v_ger, 'prova-pend-1', true);
  IF (v_res ->> 'concluida')::boolean OR v_res ->> 'motivo' <> 'prazo_de_abandono' THEN
    RAISE EXCEPTION 'antes de 24 h abandonar não dá baixa: %', v_res;
  END IF;
  UPDATE private.evolution_compensacao_pendente
     SET criada_em = now() - interval '25 hours', ultimo_delete_em = now() - interval '30 seconds'
   WHERE shop_id = v_loja;
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  IF NOT (v_res ->> 'expirada')::boolean THEN
    RAISE EXCEPTION 'a reconciliação deveria avisar o prazo vencido: %', v_res;
  END IF;
  v_ger := (v_res ->> 'generation')::bigint;
  -- vencido o prazo, nem o próprio lease da reconciliação autoriza delete (a
  -- trava é atômica, no banco: vale mesmo se o prazo vencer no meio da rodada)
  v_res := public.evolution_reservar_compensacao(v_loja, v_rec, v_ger, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'prazo_de_abandono' THEN
    RAISE EXCEPTION 'prazo vencido: a reserva não autoriza delete: %', v_res;
  END IF;
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, v_ger, 'prova-pend-1', true);
  IF (v_res ->> 'concluida')::boolean OR v_res ->> 'motivo' <> 'prazo_de_abandono' THEN
    RAISE EXCEPTION 'prazo vencido mas delete recente: espera a quarentena: %', v_res;
  END IF;
  UPDATE private.evolution_compensacao_pendente SET ultimo_delete_em = now() - interval '121 seconds'
   WHERE shop_id = v_loja;
  -- a loja segue vinculada ao nome abandonado (recriação de uma instância persistida)
  UPDATE public.shops SET whatsapp_instance_name = 'prova-pend-1', whatsapp_status = 'connecting'
   WHERE id = v_loja;
  IF public.evolution_nome_instancia(v_loja, 'prova-pend-1') <> 'prova-pend-1' THEN
    RAISE EXCEPTION 'nome ainda não aposentado deveria ser o próprio base';
  END IF;
  v_rec := gen_random_uuid();
  v_res := public.evolution_compensacao_iniciar_reconciliacao(v_loja, v_rec, 60);
  v_res := public.evolution_compensacao_concluir(v_loja, v_rec, (v_res ->> 'generation')::bigint, 'prova-pend-1', true);
  IF NOT (v_res ->> 'concluida')::boolean OR NOT (v_res ->> 'abandonada')::boolean
     OR NOT (v_res ->> 'nome_aposentado')::boolean THEN
    RAISE EXCEPTION 'prazo vencido e quarentena cumprida: dá baixa por abandono: %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'o abandono deveria apagar a pendência';
  END IF;

  -- 8c. o nome abandonado é APOSENTADO (um DELETE antigo ainda pode alcançá-lo):
  -- a loja se desvincula dele, "present" o recusa, a reserva não o autoriza e a
  -- próxima conexão recebe um nome novo
  IF NOT EXISTS (SELECT 1 FROM private.evolution_nome_aposentado
                  WHERE shop_id = v_loja AND instance_name = 'prova-pend-1') THEN
    RAISE EXCEPTION 'o abandono deveria aposentar o nome';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja
              AND (whatsapp_instance_name IS NOT NULL OR whatsapp_status <> 'disconnected'))
     OR NOT EXISTS (SELECT 1 FROM public.evolution_instance_operation_leases
                     WHERE shop_id = v_loja AND desired_state = 'absent' AND lease_token IS NULL) THEN
    RAISE EXCEPTION 'o abandono deveria desvincular a loja do nome aposentado';
  END IF;
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1', gen_random_uuid(), 120);
  IF (v_res ->> 'claimed')::boolean OR v_res ->> 'reason' IS DISTINCT FROM 'instance_name_retired' THEN
    RAISE EXCEPTION 'present com nome aposentado deveria ser recusado: %', v_res;
  END IF;
  IF public.evolution_nome_instancia(v_loja, 'prova-pend-1') <> 'prova-pend-1_r2'
     OR public.evolution_nome_instancia(v_loja2, 'prova-pend-1') <> 'prova-pend-1' THEN
    RAISE EXCEPTION 'o nome novo deveria pular só o aposentado desta loja';
  END IF;
  INSERT INTO private.evolution_nome_aposentado (shop_id, instance_name) VALUES (v_loja, 'prova-pend-1_r2');
  IF public.evolution_nome_instancia(v_loja, 'prova-pend-1') <> 'prova-pend-1_r3' THEN
    RAISE EXCEPTION 'o nome novo deveria pular todos os aposentados';
  END IF;
  DELETE FROM private.evolution_nome_aposentado WHERE shop_id = v_loja AND instance_name = 'prova-pend-1_r2';
  -- o nome novo nasce normalmente
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'present', 'prova-pend-1_r2', v_tok, 120);
  IF v_res ->> 'claimed' <> 'true' THEN RAISE EXCEPTION 'present com o nome novo deveria seguir: %', v_res; END IF;
  PERFORM public.release_evolution_instance_operation(v_loja, v_tok, (v_res ->> 'generation')::bigint);
  -- nem um lease próprio autoriza delete do nome aposentado (nenhuma pendência nasce)
  v_tok := gen_random_uuid();
  v_res := public.claim_evolution_instance_operation(v_loja, 'absent', 'prova-pend-1', v_tok, 120);
  v_res := public.evolution_reservar_compensacao(v_loja, v_tok, (v_res ->> 'generation')::bigint, 'prova-pend-1', 60);
  IF (v_res ->> 'pode_apagar')::boolean OR v_res ->> 'motivo' <> 'nome_aposentado'
     OR EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'nome aposentado não autoriza delete nem grava pendência: %', v_res;
  END IF;
  DELETE FROM public.evolution_instance_operation_leases WHERE shop_id = v_loja;
  BEGIN
    PERFORM public.evolution_nome_instancia(v_loja, ' ');
    RAISE EXCEPTION 'base vazio deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.evolution_compensacao_concluir(v_loja, gen_random_uuid(), 1, 'prova-pend-1', NULL);
    RAISE EXCEPTION 'abandonar nulo deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- 9. lista da rotina e entradas inválidas
  INSERT INTO private.evolution_compensacao_pendente (shop_id, instance_name, generation)
  VALUES (v_loja, 'prova-pend-1', 1);
  SELECT count(*) INTO v_n FROM public.evolution_compensacoes_pendentes(100) WHERE shop_id = v_loja;
  IF v_n <> 1 THEN RAISE EXCEPTION 'a lista deveria trazer a pendência: %', v_n; END IF;
  BEGIN
    PERFORM public.evolution_compensacoes_pendentes(0);
    RAISE EXCEPTION 'limite 0 deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.evolution_compensacao_iniciar_reconciliacao(v_loja, gen_random_uuid(), 61);
    RAISE EXCEPTION 'prazo acima do teto deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.evolution_compensacao_concluir(v_loja, gen_random_uuid(), 1, ' ');
    RAISE EXCEPTION 'nome vazio deveria ser recusado';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- a outra loja ficou intacta
  IF (SELECT to_jsonb(l) FROM public.evolution_instance_operation_leases l WHERE shop_id = v_loja2) IS DISTINCT FROM v_outra
     OR EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'a outra loja foi alterada';
  END IF;

  -- só o servidor executa; a tabela não é de ninguém além do dono
  FOREACH v_fn IN ARRAY ARRAY[
    'public.evolution_compensacao_concluir(uuid, uuid, bigint, text, boolean)',
    'public.evolution_compensacao_iniciar_reconciliacao(uuid, uuid, integer)',
    'public.evolution_compensacoes_pendentes(integer)',
    'public.evolution_nome_instancia(uuid, text)',
    'public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer)',
    'public.claim_evolution_instance_operation(uuid, text, text, uuid, integer)'
  ] LOOP
    FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_papel, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% não deveria executar %', v_papel, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role deveria executar %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_papel, 'private.evolution_compensacao_pendente', 'SELECT')
       OR has_table_privilege(v_papel, 'private.evolution_compensacao_pendente', 'DELETE') THEN
      RAISE EXCEPTION '% não deveria acessar a tabela de pendências', v_papel;
    END IF;
    IF has_table_privilege(v_papel, 'private.evolution_nome_aposentado', 'SELECT')
       OR has_table_privilege(v_papel, 'private.evolution_nome_aposentado', 'DELETE') THEN
      RAISE EXCEPTION '% não deveria acessar a tabela de nomes aposentados', v_papel;
    END IF;
  END LOOP;

  RAISE NOTICE 'compensação pendente Evolution OK';
END $$;

-- a rotina que a migração agenda é EXATAMENTE a que o portão de deploy exige:
-- supabase/verificacoes/deploy-rotinas-agendadas.sql guarda o MD5 do comando
-- inteiro (tests/unit/evolution-compensacoes-rota.test.ts confere que o portão
-- traz este mesmo MD5). Mudou o comando na migração? Atualize os dois juntos.
DO $$
DECLARE r record;
BEGIN
  -- banco novo sem os segredos do deploy: sentinelas NESTA transação (desfeita)
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    PERFORM vault.create_secret('https://hook.invalid', 'BARBER_HOOK_BASE_URL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') THEN
    PERFORM vault.create_secret('sentinela-de-teste', 'CRON_SECRET');
  END IF;
  -- job já existente: estraga horário, comando e ativo, para provar que é a
  -- função que o deixa certo
  PERFORM cron.alter_job(j.jobid, schedule := '0 0 1 1 *', command := 'SELECT 1', active := false)
     FROM cron.job j WHERE j.jobname = 'brizu-evolution-compensacoes';
  IF public.brizu_agendar_reconciliar_evolution() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'brizu_agendar_reconciliar_evolution() não agendou (pg_cron ou pg_net ausentes?)';
  END IF;
  SELECT j.active, j.schedule, j.command INTO STRICT r
    FROM cron.job j WHERE j.jobname = 'brizu-evolution-compensacoes';
  IF r.active IS DISTINCT FROM true OR r.schedule IS DISTINCT FROM '*/5 * * * *'
     OR md5(replace(r.command, chr(13) || chr(10), chr(10))) IS DISTINCT FROM '70cbc77169c413ed974479aebcea3d26' THEN
    RAISE EXCEPTION 'brizu-evolution-compensacoes não é a rotina que o portão de deploy exige (ativa=%, horário=%, md5=%)',
      r.active, r.schedule, md5(replace(r.command, chr(13) || chr(10), chr(10)));
  END IF;
  IF has_function_privilege('anon', 'public.brizu_agendar_reconciliar_evolution()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_agendar_reconciliar_evolution()', 'EXECUTE') THEN
    RAISE EXCEPTION 'só o servidor agenda a rotina';
  END IF;
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-compensacao-pendente-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-compensacao-pendente-%') THEN
    RAISE EXCEPTION 'a prova da compensação pendente deixou dados para trás';
  END IF;
END $$;
