-- R66 (20261124003604): só dona e sócia cancelam; só o emissor confirma; a consulta tem fim; a cancelada libera outra nota.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: com is_shop_owner no lugar de brizu_dona_da_loja, sem a conferência do estado "emitida", com "incerta"
-- cancelando a nota, sem o fim das 24 horas ou com o índice antigo da nota viva, este arquivo REPROVA.
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid();   -- dona de outro estabelecimento
  v_porque constant text := 'O valor saiu errado na nota';
  v_loja uuid; v_outra_loja uuid; v_corte uuid; v_ficha uuid; v_comanda uuid; v_nota uuid; v_fila uuid; v_comanda_2 uuid;
  v_j jsonb; r record; p record; v_papel text; v_f text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'cancela-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_outra]) AS u;
  INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
  VALUES (v_dona, 'Estúdio Cancela', 'prova-cancela-' || replace(v_dona::text, '-', ''), '11222333000181', ARRAY['salao']) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_outra, 'Outro', 'prova-cancela-' || replace(v_outra::text, '-', ''), ARRAY['salao']) RETURNING id INTO v_outra_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Cliente', '11955553481') RETURNING id INTO v_ficha;
  INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
  VALUES (v_loja, v_ficha, 'closed', 8000, now()) RETURNING id INTO v_comanda;
  INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
  VALUES (v_loja, v_ficha, 'closed', 8000, now()) RETURNING id INTO v_comanda_2;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents) VALUES
    (v_comanda, v_loja, 'service', v_corte, 'Corte', 8000, 8000), (v_comanda_2, v_loja, 'service', v_corte, 'Corte', 8000, 8000);
  SET LOCAL session_replication_role = origin;
  PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:chave', '1111', NULL);
  PERFORM public.brizu_emissor_testado(v_loja, v_dona, (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid,
                                       NULL, '11222333000181', '060101');
  INSERT INTO private.brizu_notas (shop_id, comanda_id, client_id, emissor, ambiente, estado, cnpj_prestador, valor_centavos,
                                   descricao, dia_do_servico, id_no_emissor, emitida_em, pedida_em)
  VALUES (v_loja, v_comanda, v_ficha, 'motor_brizu', 'homologacao', 'emitida', '11222333000181', 8000, 'Corte', current_date,
          gen_random_uuid(), now(), now() - interval '1 hour') RETURNING id INTO v_nota;
  INSERT INTO private.brizu_nota_arquivos (nota_id, xml, pdf, numero) VALUES (v_nota, '<NFSe/>', '%PDF-1.7', '12');
  INSERT INTO private.brizu_notas (shop_id, comanda_id, client_id, emissor, ambiente, estado, cnpj_prestador, valor_centavos,
                                   descricao, dia_do_servico)
  VALUES (v_loja, v_comanda_2, v_ficha, 'motor_brizu', 'homologacao', 'conferindo', '11222333000181', 8000, 'Corte', current_date)
  RETURNING id INTO v_fila;

  -- cada papel: sem motivo, quem pode recebe 'motivo_invalido' e nada é gravado; a resposta nunca é nula
  FOR p IN
    SELECT * FROM (VALUES
      ('dona', v_dona, true, true), ('sócia', v_socia, true, true), ('administração', v_admin, true, false),
      ('gerência', v_gerente, true, false), ('recepção', v_recepcao, true, false), ('profissional', v_prof, false, false),
      ('cliente', v_cliente, false, false), ('estranho', v_estranho, false, false),
      ('dona de outro estabelecimento', v_outra, false, false), ('sem conta', NULL::uuid, false, false)
    ) AS t(papel, conta, atende, cancela) LOOP
    IF public.brizu_cancelamento_pedir(v_loja, v_nota, p.conta, NULL, NULL)
       IS DISTINCT FROM (CASE WHEN p.cancela THEN 'motivo_invalido' ELSE 'nao_encontrada' END) THEN
      RAISE EXCEPTION 'FALHOU: cancelar, %', p.papel;
    END IF;
    v_j := public.brizu_nota_ver(v_loja, v_comanda, p.conta);
    IF (v_j IS NOT NULL) IS DISTINCT FROM p.atende OR (p.atende AND (v_j->>'pode_cancelar')::boolean IS DISTINCT FROM p.cancela) THEN
      RAISE EXCEPTION 'FALHOU: ver, %: %', p.papel, v_j;
    END IF;
  END LOOP;
  IF public.brizu_cancelamento_pedir(v_outra_loja, v_nota, v_outra, 'erro', v_porque) IS DISTINCT FROM 'nao_encontrada' THEN
    RAISE EXCEPTION 'FALHOU: cancelou nota de outro estabelecimento';
  END IF;

  -- o que não se cancela
  IF public.brizu_cancelamento_pedir(v_loja, v_fila, v_dona, 'erro', v_porque) IS DISTINCT FROM 'nao_emitida'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'erro', '   curto       ') IS DISTINCT FROM 'motivo_invalido'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'erro', repeat('x', 256)) IS DISTINCT FROM 'motivo_invalido'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'inventado', v_porque) IS DISTINCT FROM 'motivo_invalido' THEN
    RAISE EXCEPTION 'FALHOU: recusa do pedido';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_nota_cancelamentos c WHERE c.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: recusa do pedido';
  END IF;

  -- plano vencido e suspensão não seguram o cancelamento; o segundo clique não faz outro
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = now(), plan_status = 'canceled' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF public.brizu_cancelamento_pedir(v_loja, v_nota, v_socia, 'erro', '  ' || v_porque || ' ') IS DISTINCT FROM 'ok'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'outro', v_porque) IS DISTINCT FROM 'ja_pedido' THEN
    RAISE EXCEPTION 'FALHOU: suspensa, ou dois cliques';
  END IF;
  IF (SELECT count(*) FROM private.brizu_nota_cancelamentos c
          WHERE c.nota_id = v_nota AND c.pedido_por = v_socia AND c.explicacao = v_porque) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: suspensa, ou dois cliques';
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = NULL, plan_status = 'active' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;

  -- a rotina reserva uma vez; a dúvida não cancela a nota; reserva alheia não vale
  SELECT * INTO r FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja;
  IF r.razao IS DISTINCT FROM 'erro' OR r.explicacao IS DISTINCT FROM v_porque OR r.chave_cifrada IS DISTINCT FROM 'enc1:chave' OR r.id_no_emissor IS NULL
     OR EXISTS (SELECT 1 FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: reserva: %', r;
  END IF;
  IF public.brizu_cancelamento_resultado(r.id, gen_random_uuid(), 'cancelada', NULL, NULL, 0) IS NOT FALSE
     OR public.brizu_cancelamento_resultado(r.id, r.reserva, 'incerta', 'sem_resposta', NULL, 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: a dúvida mexeu na nota';
  END IF;
  IF (SELECT n.estado FROM private.brizu_notas n WHERE n.id = v_nota) IS DISTINCT FROM 'emitida'
     OR public.brizu_nota_pedir(v_loja, v_comanda, v_dona, NULL, NULL) IS DISTINCT FROM 'ja_pedida' THEN
    RAISE EXCEPTION 'FALHOU: a dúvida mexeu na nota';
  END IF;

  -- 24 horas sem resposta: a consulta para, a plataforma conta e a dona é avisada uma vez
  UPDATE private.brizu_nota_cancelamentos SET ate = now(), proxima_em = now() WHERE id = r.id;
  IF EXISTS (SELECT 1 FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: a consulta não teve fim';
  END IF;
  v_j := public.brizu_cancelamentos_sem_definicao();
  IF coalesce((v_j->>'quantas')::int, 0) < 1 OR (v_j->'avisar' ? v_loja::text) IS NOT TRUE
     OR (public.brizu_cancelamentos_sem_definicao()->'avisar' ? v_loja::text) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: sem definição: %', v_j;
  END IF;
  UPDATE private.brizu_nota_cancelamentos SET avisar_em = now() WHERE id = r.id;
  IF (public.brizu_cancelamentos_sem_definicao()->'avisar' ? v_loja::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: o e-mail que não saiu não foi repetido';
  END IF;
  PERFORM public.brizu_cancelamento_avisado(v_loja);
  UPDATE private.brizu_nota_cancelamentos SET avisar_em = now() WHERE id = r.id;
  IF (public.brizu_cancelamentos_sem_definicao()->'avisar' ? v_loja::text) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: avisou de novo depois do e-mail';
  END IF;

  -- "Conferir de novo": o mesmo pedido, com outras 24 horas; a administração não
  IF public.brizu_cancelamento_pedir(v_loja, v_nota, v_admin, NULL, NULL) IS DISTINCT FROM 'nao_encontrada'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: conferir de novo';
  END IF;
  IF (SELECT count(*) FROM private.brizu_nota_cancelamentos c WHERE c.nota_id = v_nota) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: conferir de novo';
  END IF;
  SELECT * INTO r FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja;
  IF r.id IS NULL THEN RAISE EXCEPTION 'FALHOU: conferir de novo não voltou para a fila'; END IF;

  -- fora do prazo: a nota continua valendo e dá para pedir de novo (ela pode ter sido cancelada direto no emissor)
  PERFORM public.brizu_cancelamento_resultado(r.id, r.reserva, 'fora_do_prazo', NULL, 'texto do órgão', 0);
  UPDATE private.brizu_nota_cancelamentos SET pedido_em = now() - interval '1 hour' WHERE id = r.id;
  v_j := public.brizu_nota_ver(v_loja, v_comanda, v_dona)->'nota';
  IF v_j->>'estado' IS DISTINCT FROM 'emitida' OR v_j->'cancelamento'->>'estado' IS DISTINCT FROM 'fora_do_prazo'
     OR v_j->'cancelamento'->>'detalhe' IS DISTINCT FROM 'texto do órgão' THEN
    RAISE EXCEPTION 'FALHOU: fora do prazo na tela: %', v_j;
  END IF;
  -- a recepção vê em que pé está, sem a explicação nem o texto do emissor
  v_j := public.brizu_nota_ver(v_loja, v_comanda, v_recepcao);
  IF v_j->'nota'->'cancelamento'->>'estado' IS DISTINCT FROM 'fora_do_prazo' OR v_j::text LIKE '%texto do órgão%' OR v_j::text LIKE '%' || v_porque || '%' THEN
    RAISE EXCEPTION 'FALHOU: a recepção viu demais: %', v_j;
  END IF;
  IF public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'nao_prestado', v_porque) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: não deu para pedir de novo';
  END IF;

  -- o dinheiro voltou: a nota não muda sozinha, e a tela avisa
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_devolucoes_de_balcao (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, feita_em)
  VALUES (gen_random_uuid(), v_loja, v_comanda, gen_random_uuid(), gen_random_uuid(), 100, 'cash', now());
  SET LOCAL session_replication_role = origin;
  v_j := public.brizu_nota_ver(v_loja, v_comanda, v_dona);
  IF (v_j->>'dinheiro_voltou')::boolean IS NOT TRUE OR v_j->'nota'->>'estado' IS DISTINCT FROM 'emitida' THEN
    RAISE EXCEPTION 'FALHOU: aviso da devolução: %', v_j;
  END IF;
  UPDATE private.brizu_devolucoes_de_balcao SET desfeita_em = now() WHERE comanda_id = v_comanda;
  IF (public.brizu_nota_ver(v_loja, v_comanda, v_dona)->>'dinheiro_voltou')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: devolução desfeita continuou avisando';
  END IF;

  -- o emissor confirma: a nota sai como cancelada, o arquivo fica e a comanda aceita outra
  SELECT * INTO r FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja;
  IF public.brizu_cancelamento_resultado(r.id, r.reserva, 'cancelada', NULL, NULL, 0) IS NOT TRUE
     OR public.brizu_cancelamento_resultado(r.id, r.reserva, 'recusada', NULL, NULL, 0) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: cancelada';
  END IF;
  IF (SELECT n.estado FROM private.brizu_notas n WHERE n.id = v_nota) IS DISTINCT FROM 'cancelada'
     OR (SELECT a.xml FROM private.brizu_nota_arquivos a WHERE a.nota_id = v_nota) IS DISTINCT FROM '<NFSe/>'
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'erro', v_porque) IS DISTINCT FROM 'ja_cancelada' THEN
    RAISE EXCEPTION 'FALHOU: cancelada';
  END IF;
  IF public.brizu_nota_pedir(v_loja, v_comanda, v_recepcao, NULL, NULL) IS DISTINCT FROM 'ok'
     OR public.brizu_nota_pedir(v_loja, v_comanda, v_dona, NULL, NULL) IS DISTINCT FROM 'ja_pedida' THEN
    RAISE EXCEPTION 'FALHOU: outra nota depois da cancelada';
  END IF;
  v_j := public.brizu_nota_ver(v_loja, v_comanda, v_recepcao);
  IF v_j->'nota'->>'estado' IS DISTINCT FROM 'na_fila' OR v_j->'nota'->>'cancelamento' IS NOT NULL
     OR jsonb_array_length(v_j->'canceladas') IS DISTINCT FROM 1 OR v_j->'canceladas'->0->>'numero' IS DISTINCT FROM '12' THEN
    RAISE EXCEPTION 'FALHOU: a cancelada na tela: %', v_j;
  END IF;

  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOR v_f IN SELECT q.oid::regprocedure::text FROM pg_proc q WHERE q.pronamespace = 'public'::regnamespace
                 AND (q.proname LIKE 'brizu\_cancelamento\_%' OR q.proname LIKE 'brizu\_cancelamentos\_%')
                 -- a do pacote de sessões é outra coisa, e a equipe a lê
                 AND q.proname <> 'brizu_cancelamentos_dos_pacotes' LOOP
      IF has_function_privilege(v_papel, v_f, 'EXECUTE') THEN RAISE EXCEPTION 'FALHOU: % executa %', v_papel, v_f; END IF;
    END LOOP;
    IF has_table_privilege(v_papel, 'private.brizu_nota_cancelamentos', 'SELECT') THEN
      RAISE EXCEPTION 'FALHOU: % lê os cancelamentos', v_papel;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
