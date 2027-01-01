-- R66 (20261124003601): uma comanda, uma nota viva; resposta perdida não pede outra; cada papel e cada estabelecimento.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: sem o índice brizu_notas_uma_viva, com "repetir" tirando de "conferindo", sem o "k.shop_id = _shop_id" do
-- pedido, ou com o valor cheio no lugar do proporcional, este arquivo REPROVA.
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();   -- a da comanda
  v_estranho constant uuid := gen_random_uuid();   -- conta sem vínculo nenhum
  v_outra constant uuid := gen_random_uuid();   -- dona de outro estabelecimento
  v_loja uuid; v_outra_loja uuid; v_corte uuid; v_massagem uuid; v_ficha uuid; p record;
  v_mista uuid; v_aberta uuid; v_produto uuid; v_zero uuid; v_outro_codigo uuid; v_devolvida uuid;
  v_versao uuid; v_ref constant uuid := gen_random_uuid(); v_no_emissor constant uuid := gen_random_uuid();
  v_j jsonb; n record; v_papel text; v_f text; v_sem_arquivo integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'nota-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_outra]) AS u;
  INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
  VALUES (v_dona, 'Estúdio Nota', 'prova-nota-' || replace(v_dona::text, '-', ''), '11222333000181', ARRAY['salao']) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_outra, 'Outro', 'prova-nota-' || replace(v_outra::text, '-', ''), ARRAY['salao']) RETURNING id INTO v_outra_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Massagem', 90, 60) RETURNING id INTO v_massagem;
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Cliente Nota', '11955550001') RETURNING id INTO v_ficha;

  -- serviço de 80 e produto de 20, com 10 de desconto: a nota é de 72
  INSERT INTO public.comandas (shop_id, client_id, status, total_cents, discount_cents, closed_at)
  VALUES (v_loja, v_ficha, 'closed', 9000, 1000, now()) RETURNING id INTO v_mista;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents) VALUES
    (v_mista, v_loja, 'service', v_corte, 'Corte', 8000, 8000), (v_mista, v_loja, 'product', NULL, 'Pomada', 2000, 2000);
  INSERT INTO public.comandas (shop_id, status, total_cents) VALUES (v_loja, 'open', 8000) RETURNING id INTO v_aberta;
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 2000, now()) RETURNING id INTO v_produto;
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 0, now()) RETURNING id INTO v_zero;
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 9000, now()) RETURNING id INTO v_outro_codigo;
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'closed', 8000, now()) RETURNING id INTO v_devolvida;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents) VALUES
    (v_aberta, v_loja, 'service', v_corte, 'Corte', 8000, 8000), (v_produto, v_loja, 'product', NULL, 'Pomada', 2000, 2000),
    (v_zero, v_loja, 'service', v_corte, 'Corte', 8000, 8000), (v_outro_codigo, v_loja, 'service', v_massagem, 'Massagem', 9000, 9000),
    (v_devolvida, v_loja, 'service', v_corte, 'Corte', 8000, 8000);
  INSERT INTO private.brizu_devolucoes_de_balcao (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, feita_em)
  VALUES (gen_random_uuid(), v_loja, v_devolvida, gen_random_uuid(), gen_random_uuid(), 100, 'cash', now());
  SET LOCAL session_replication_role = origin;

  -- sem emissor pronto não há pedido
  IF (public.brizu_nota_ver(v_loja, v_mista, v_dona)->>'usa_emissor')::boolean
     OR public.brizu_nota_pedir(v_loja, v_mista, v_dona, NULL, NULL) IS DISTINCT FROM 'falta_configurar' THEN
    RAISE EXCEPTION 'FALHOU: pediu nota sem emissor';
  END IF;
  PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:chave', '1111', NULL);
  v_versao := (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid;
  IF public.brizu_nota_pedir(v_loja, v_mista, v_dona, NULL, NULL) IS DISTINCT FROM 'falta_configurar' THEN
    RAISE EXCEPTION 'FALHOU: pediu nota com chave sem teste';
  END IF;
  PERFORM public.brizu_emissor_testado(v_loja, v_dona, v_versao, NULL, '11222333000181', '060101');
  PERFORM public.brizu_servico_na_nota_gravar(v_loja, v_dona, v_massagem, NULL, '060401');

  -- cada papel em cada função. Na comanda aberta, quem pode pedir recebe 'comanda_aberta' e nada é gravado
  FOR p IN
    SELECT * FROM (VALUES
      ('dona', v_dona, true, true), ('sócia', v_socia, true, true), ('administração', v_admin, true, true),
      ('gerência', v_gerente, true, false), ('recepção', v_recepcao, true, false), ('profissional', v_prof, false, false),
      ('cliente', v_cliente, false, false), ('estranho', v_estranho, false, false),
      ('dona de outro estabelecimento', v_outra, false, false), ('sem conta', NULL::uuid, false, false)
    ) AS t(papel, conta, atende, configura) LOOP
    IF (public.brizu_nota_ver(v_loja, v_mista, p.conta) IS NOT NULL) IS DISTINCT FROM p.atende THEN
      RAISE EXCEPTION 'FALHOU: ver, %', p.papel;
    END IF;
    IF public.brizu_nota_pedir(v_loja, v_aberta, p.conta, NULL, NULL)
       IS DISTINCT FROM (CASE WHEN p.atende THEN 'comanda_aberta' ELSE 'nao_encontrada' END) THEN
      RAISE EXCEPTION 'FALHOU: pedir, %', p.papel;
    END IF;
    IF public.brizu_emissor_aviso_gravar(v_loja, p.conta, v_versao, gen_random_uuid(), 'enc1:x') IS DISTINCT FROM p.configura THEN
      RAISE EXCEPTION 'FALHOU: gravar o segredo do aviso, %', p.papel;
    END IF;
  END LOOP;
  IF public.brizu_nota_ver(v_outra_loja, v_mista, v_outra) IS NOT NULL
     OR public.brizu_nota_pedir(v_outra_loja, v_mista, v_outra, NULL, NULL) IS DISTINCT FROM 'nao_encontrada' THEN
    RAISE EXCEPTION 'FALHOU: comanda de outro estabelecimento';
  END IF;

  -- o que não vira nota
  IF public.brizu_nota_pedir(v_loja, v_aberta, v_dona, NULL, NULL) IS DISTINCT FROM 'comanda_aberta'
     OR public.brizu_nota_pedir(v_loja, v_produto, v_dona, NULL, NULL) IS DISTINCT FROM 'sem_servico'
     OR public.brizu_nota_pedir(v_loja, v_zero, v_dona, NULL, NULL) IS DISTINCT FROM 'valor_zero'
     OR public.brizu_nota_pedir(v_loja, v_outro_codigo, v_dona, NULL, NULL) IS DISTINCT FROM 'outro_codigo'
     OR public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL) IS DISTINCT FROM 'houve_devolucao' THEN
    RAISE EXCEPTION 'FALHOU: recusa';
  END IF;
  UPDATE private.brizu_devolucoes_de_balcao SET desfeita_em = now() WHERE comanda_id = v_devolvida;
  IF public.brizu_nota_ver(v_loja, v_devolvida, v_dona)->>'recusa' IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: devolução desfeita continuou barrando';
  END IF;

  -- a conferência fica num IF à parte: no mesmo, a subconsulta leria o banco de antes do pedido
  -- pede uma vez; o segundo clique não faz outra
  IF public.brizu_nota_pedir(v_loja, v_mista, v_recepcao, 'Cliente Nota', '52998224725') IS DISTINCT FROM 'ok'
     OR public.brizu_nota_pedir(v_loja, v_mista, v_dona, NULL, NULL) IS DISTINCT FROM 'ja_pedida' THEN
    RAISE EXCEPTION 'FALHOU: dois cliques';
  END IF;
  IF (SELECT count(*) FROM private.brizu_notas x WHERE x.comanda_id = v_mista) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: dois cliques';
  END IF;
  v_j := public.brizu_nota_ver(v_loja, v_mista, v_recepcao)->'nota';
  IF v_j->>'estado' IS DISTINCT FROM 'na_fila' OR (v_j->>'valor_centavos')::int IS DISTINCT FROM 7200 OR (v_j->>'de_teste')::boolean IS NOT TRUE
     OR v_j::text LIKE '%52998224725%' THEN
    RAISE EXCEPTION 'FALHOU: a nota na tela: %', v_j;
  END IF;

  -- a rotina reserva; ninguém pega a mesma; resposta perdida fica em conferência e dali só o emissor tira
  SELECT * INTO n FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  IF n.estado IS DISTINCT FROM 'enviando' OR n.descricao IS DISTINCT FROM 'Corte' OR n.chave_cifrada IS DISTINCT FROM 'enc1:chave' OR n.cpf_ou_cnpj IS DISTINCT FROM '52998224725' THEN
    RAISE EXCEPTION 'FALHOU: reserva: %', n;
  END IF;
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: a mesma nota reservada duas vezes';
  END IF;
  IF public.brizu_nota_resultado(n.id, gen_random_uuid(), 'emitida', NULL, NULL, v_no_emissor, 0) IS NOT FALSE
     OR public.brizu_nota_resultado(n.id, n.reserva, 'incerta', 'sem_resposta', NULL, NULL, 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: resultado com reserva alheia';
  END IF;
  IF public.brizu_nota_pedir(v_loja, v_mista, v_dona, NULL, NULL) IS DISTINCT FROM 'ja_pedida' THEN
    RAISE EXCEPTION 'FALHOU: pediu outra com a primeira em conferência';
  END IF;
  -- o aviso do emissor adianta a conferência
  PERFORM public.brizu_notas_conferir_ja(v_loja);
  SELECT * INTO n FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  IF n.estado IS DISTINCT FROM 'conferindo' THEN RAISE EXCEPTION 'FALHOU: o aviso não adiantou: %', n; END IF;
  PERFORM public.brizu_nota_resultado(n.id, n.reserva, 'repetir', 'sem_resposta', NULL, NULL, 0);
  IF (SELECT x.estado FROM private.brizu_notas x WHERE x.id = n.id) IS DISTINCT FROM 'conferindo' THEN
    RAISE EXCEPTION 'FALHOU: "repetir" tirou da conferência';
  END IF;

  -- um dia sem resposta: oferece o aviso, repete depois de uma hora se o e-mail não saiu, e para quando sai
  UPDATE private.brizu_notas SET primeira_em = now() - interval '25 hours' WHERE id = n.id;
  IF (public.brizu_notas_presas()->'avisar' ? v_loja::text) IS NOT TRUE OR (public.brizu_notas_presas()->'avisar' ? v_loja::text) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: aviso da nota presa';
  END IF;
  UPDATE private.brizu_notas SET avisar_em = now() WHERE id = n.id;
  IF (public.brizu_notas_presas()->'avisar' ? v_loja::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: o e-mail que não saiu não foi repetido';
  END IF;
  PERFORM public.brizu_nota_presa_avisada(v_loja);
  UPDATE private.brizu_notas SET avisar_em = now() WHERE id = n.id;
  IF (public.brizu_notas_presas()->'avisar' ? v_loja::text) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: avisou de novo depois do e-mail';
  END IF;

  -- emitida: os arquivos entram na fila, e o guardado não é trocado
  UPDATE private.brizu_notas SET proxima_em = now() WHERE id = n.id;
  SELECT * INTO n FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  PERFORM public.brizu_nota_resultado(n.id, n.reserva, 'emitida', NULL, NULL, v_no_emissor, 0);
  IF NOT EXISTS (SELECT 1 FROM public.brizu_notas_a_baixar(20) b WHERE b.id = n.id AND b.falta_xml AND b.falta_pdf) THEN
    RAISE EXCEPTION 'FALHOU: os arquivos não entraram na fila';
  END IF;
  -- parada só depois de 5 tentativas, e sai da conta quando os dois chegam
  v_sem_arquivo := public.brizu_notas_sem_arquivo();
  UPDATE private.brizu_nota_arquivos SET tentativas = 5 WHERE nota_id = n.id;
  IF public.brizu_notas_sem_arquivo() IS DISTINCT FROM v_sem_arquivo + 1 THEN
    RAISE EXCEPTION 'FALHOU: nota sem arquivo depois de 5 tentativas não foi contada';
  END IF;
  PERFORM public.brizu_nota_guardar(n.id, '<nota/>', NULL);
  PERFORM public.brizu_nota_guardar(n.id, '<outra/>', encode('%PDF-1.7'::bytea, 'base64'));
  IF (SELECT a.xml || convert_from(a.pdf, 'UTF8') FROM private.brizu_nota_arquivos a WHERE a.nota_id = n.id) IS DISTINCT FROM '<nota/>%PDF-1.7' THEN
    RAISE EXCEPTION 'FALHOU: arquivo guardado foi trocado ou perdido';
  END IF;
  IF public.brizu_notas_sem_arquivo() IS DISTINCT FROM v_sem_arquivo THEN
    RAISE EXCEPTION 'FALHOU: nota com os arquivos guardados ainda conta';
  END IF;
  IF public.brizu_nota_pedir(v_loja, v_mista, v_dona, NULL, NULL) IS DISTINCT FROM 'ja_pedida' THEN
    RAISE EXCEPTION 'FALHOU: nota emitida aceitou outra';
  END IF;

  -- recusada libera outra
  PERFORM public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL);
  SELECT * INTO n FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  PERFORM public.brizu_nota_resultado(n.id, n.reserva, 'recusada', 'dado_recusado', 'x', NULL, 0);
  IF public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: depois da recusa não deu para pedir de novo';
  END IF;
  IF (SELECT count(*) FROM private.brizu_notas x WHERE x.comanda_id = v_devolvida) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'FALHOU: depois da recusa não deu para pedir de novo';
  END IF;

  -- devolução entre o pedido e o envio: a nota não sai, e a comanda diz por quê
  UPDATE private.brizu_devolucoes_de_balcao SET desfeita_em = NULL WHERE comanda_id = v_devolvida;
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: a nota saiu depois da devolução';
  END IF;
  v_j := public.brizu_nota_ver(v_loja, v_devolvida, v_dona);
  IF v_j->>'recusa' IS DISTINCT FROM 'houve_devolucao' OR NOT EXISTS (
    SELECT 1 FROM private.brizu_notas x
     WHERE x.comanda_id = v_devolvida AND x.estado = 'recusada' AND x.motivo = 'comanda_mudou') THEN
    RAISE EXCEPTION 'FALHOU: a nota parada pela devolução: %', v_j;
  END IF;
  UPDATE private.brizu_devolucoes_de_balcao SET desfeita_em = now() WHERE comanda_id = v_devolvida;
  -- o mesmo quando muda o valor
  PERFORM public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL);
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET total_cents = 7000 WHERE id = v_devolvida;
  SET LOCAL session_replication_role = origin;
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: a nota saiu com o valor antigo';
  END IF;
  IF public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: depois da mudança não deu para pedir de novo';
  END IF;

  -- o segredo do aviso: só quem configura grava, e só vale para a chave de agora
  IF public.brizu_emissor_aviso_gravar(v_loja, v_recepcao, v_versao, v_ref, 'enc1:segredo') IS NOT FALSE
     OR public.brizu_emissor_aviso_gravar(v_loja, v_dona, gen_random_uuid(), v_ref, 'enc1:segredo') IS NOT FALSE
     OR public.brizu_emissor_aviso_gravar(v_loja, v_dona, v_versao, v_ref, 'enc1:segredo') IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: segredo do aviso';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_emissor_aviso_segredo(v_ref) s WHERE s.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: segredo do aviso';
  END IF;
  PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:nova', '2222', v_versao);
  IF EXISTS (SELECT 1 FROM public.brizu_emissor_aviso_segredo(v_ref)) THEN
    RAISE EXCEPTION 'FALHOU: o segredo da chave antiga continuou valendo';
  END IF;
  -- a chave trocada ainda não foi testada: a nota da fila espera a configuração, não sai com ela
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: nota saiu com chave sem teste';
  END IF;
  IF (SELECT x.estado FROM private.brizu_notas x WHERE x.comanda_id = v_devolvida AND x.estado IS DISTINCT FROM 'recusada') IS DISTINCT FROM 'falta_configurar' THEN
    RAISE EXCEPTION 'FALHOU: nota saiu com chave sem teste';
  END IF;

  -- e se o CNPJ também mudou, a nota parada nunca mais serve: pedir de novo faz outra, com o CNPJ de hoje e o documento já dado
  UPDATE private.brizu_notas SET nome_na_nota = 'Cliente Nota', cpf_ou_cnpj = '52998224725'
   WHERE comanda_id = v_devolvida AND estado = 'falta_configurar';
  UPDATE public.shops SET cnpj = '11444777000161' WHERE id = v_loja;
  IF public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL) IS DISTINCT FROM 'falta_configurar' THEN
    RAISE EXCEPTION 'FALHOU: pediu nota com a chave nova sem teste';
  END IF;
  PERFORM public.brizu_emissor_testado(v_loja, v_dona, (SELECT e.versao FROM private.brizu_emissor_da_loja e WHERE e.shop_id = v_loja),
                                       NULL, '11444777000161', '060101');
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: a nota do CNPJ antigo saiu com a chave do novo';
  END IF;
  IF public.brizu_nota_pedir(v_loja, v_devolvida, v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a nota parada pelo CNPJ antigo prendeu a comanda';
  END IF;
  IF (SELECT count(*) FROM private.brizu_notas x WHERE x.comanda_id = v_devolvida AND x.estado <> 'recusada') IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM private.brizu_notas x WHERE x.comanda_id = v_devolvida AND x.estado = 'recusada' AND x.motivo = 'emissor_mudou')
     OR NOT EXISTS (SELECT 1 FROM private.brizu_notas x WHERE x.comanda_id = v_devolvida AND x.estado = 'na_fila'
                       AND x.cnpj_prestador = '11444777000161' AND x.cpf_ou_cnpj = '52998224725' AND x.nome_na_nota = 'Cliente Nota') THEN
    RAISE EXCEPTION 'FALHOU: a nota nova depois da troca de CNPJ';
  END IF;

  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOR v_f IN SELECT fn.oid::regprocedure::text FROM pg_proc fn WHERE fn.pronamespace = 'public'::regnamespace
                 AND fn.proname <> 'brizu_nota_baixar'  -- é da pessoa: tests/sql/entrega-da-nota.sql
                 AND (fn.proname LIKE 'brizu\_nota\_%' OR fn.proname LIKE 'brizu\_notas\_%' OR fn.proname LIKE 'brizu\_emissor\_aviso\_%') LOOP
      IF has_function_privilege(v_papel, v_f, 'EXECUTE') THEN RAISE EXCEPTION 'FALHOU: % executa %', v_papel, v_f; END IF;
    END LOOP;
    IF has_table_privilege(v_papel, 'private.brizu_notas', 'SELECT') THEN RAISE EXCEPTION 'FALHOU: % lê as notas', v_papel; END IF;
  END LOOP;
END $$;

ROLLBACK;
