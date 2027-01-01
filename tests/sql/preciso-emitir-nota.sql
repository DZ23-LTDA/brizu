-- R66 (20261124003605): com profissional parceiro a comanda não emite; sem resposta e com mais de um profissional, também não.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: sem as recusas em private.brizu_nota_conta(), com is_shop_staff na gravação, com a nota da fila saindo ou
-- caindo antes da resposta ou sem o gatilho da emissão de verdade, este arquivo REPROVA.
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
  v_loja uuid; v_corte uuid; v_ficha uuid; v_comandas uuid[]; v_c uuid; v_nota uuid; v_reserva uuid; v_barrou boolean; p record; v_j jsonb; v_f text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'resposta-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_outra]) AS u;
  INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
  VALUES (v_dona, 'Estúdio Parceria', 'prova-parceiro-' || replace(v_dona::text, '-', ''), '11222333000181', ARRAY['salao']) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos) VALUES (v_outra, 'Outro', 'prova-parceiro-' || replace(v_outra::text, '-', ''), ARRAY['salao']);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Cliente', '11955553509') RETURNING id INTO v_ficha;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Ana', true), (v_loja, 'Saiu', false);
  FOR i IN 1..4 LOOP
    INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
    VALUES (v_loja, v_ficha, 'closed', 8000, now()) RETURNING id INTO v_c;
    v_comandas := v_comandas || v_c;
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents)
    VALUES (v_c, v_loja, 'service', v_corte, 'Corte', 8000, 8000);
  END LOOP;
  SET LOCAL session_replication_role = origin;

  -- quem responde: dona, sócia e administração
  FOR p IN
    SELECT * FROM (VALUES
      ('dona', v_dona, true), ('sócia', v_socia, true), ('administração', v_admin, true), ('gerência', v_gerente, false),
      ('recepção', v_recepcao, false), ('profissional', v_prof, false), ('cliente', v_cliente, false),
      ('estranho', v_estranho, false), ('dona de outro estabelecimento', v_outra, false), ('sem conta', NULL::uuid, false)
    ) AS t(papel, conta, responde) LOOP
    IF (public.brizu_nota_resposta_ver(v_loja, p.conta) IS NOT NULL) IS DISTINCT FROM p.responde
       OR public.brizu_nota_resposta_gravar(v_loja, p.conta, 'nao_sei', NULL) IS DISTINCT FROM p.responde THEN
      RAISE EXCEPTION 'FALHOU: responder, %', p.papel;
    END IF;
  END LOOP;

  -- a trava do parceiro vem antes da configuração: ninguém configura à toa
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, true);
  IF public.brizu_nota_pedir(v_loja, v_comandas[1], v_dona, NULL, NULL) IS DISTINCT FROM 'parceiro' THEN
    RAISE EXCEPTION 'FALHOU: parceiro sem emissor';
  END IF;
  DELETE FROM private.brizu_nota_respostas WHERE shop_id = v_loja;
  PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:chave', '1111', NULL);
  PERFORM public.brizu_emissor_testado(v_loja, v_dona, (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid,
                                       NULL, '11222333000181', '060101');

  -- uma profissional ativa (a que saiu não conta): emite sem responder
  IF public.brizu_nota_pedir(v_loja, v_comandas[1], v_recepcao, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: uma profissional só';
  END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Bia', true);
  SET LOCAL session_replication_role = origin;
  IF public.brizu_nota_pedir(v_loja, v_comandas[2], v_recepcao, NULL, NULL) IS DISTINCT FROM 'responda_parceiro'
     OR (public.brizu_nota_resposta_ver(v_loja, v_dona)->>'falta_parceiro')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: duas profissionais sem resposta';
  END IF;
  -- num IF à parte: no mesmo, a subconsulta leria o banco de antes do pedido
  IF EXISTS (SELECT 1 FROM private.brizu_notas n WHERE n.comanda_id = v_comandas[2]) THEN
    RAISE EXCEPTION 'FALHOU: duas profissionais sem resposta';
  END IF;
  -- a que já estava na fila espera: não sai nem cai
  IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: saiu nota antes da resposta';
  END IF;
  IF (SELECT n.estado FROM private.brizu_notas n WHERE n.comanda_id = v_comandas[1]) IS DISTINCT FROM 'na_fila' THEN
    RAISE EXCEPTION 'FALHOU: a pergunta derrubou a nota da fila';
  END IF;
  -- responder nada não é resposta
  v_barrou := false;
  BEGIN
    PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, NULL);
  EXCEPTION WHEN invalid_parameter_value THEN v_barrou := true;
  END;
  IF NOT v_barrou THEN RAISE EXCEPTION 'FALHOU: gravou sem resposta nenhuma'; END IF;

  -- "não" libera, a da fila também; "sim" segura as novas e a que ainda não saiu, e não toca na emitida
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_admin, NULL, false);
  SELECT r.id INTO v_nota FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  IF v_nota IS NULL THEN RAISE EXCEPTION 'FALHOU: respondeu, e a nota da fila não saiu'; END IF;
  UPDATE private.brizu_notas SET estado = 'emitida', emitida_em = now(), id_no_emissor = gen_random_uuid(), reserva = NULL WHERE id = v_nota;
  IF public.brizu_nota_pedir(v_loja, v_comandas[2], v_recepcao, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: respondeu que não tem parceiro e não emitiu';
  END IF;
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, 'quero_emitir', true);
  v_j := public.brizu_nota_resposta_ver(v_loja, v_dona);
  IF public.brizu_nota_pedir(v_loja, v_comandas[3], v_dona, NULL, NULL) IS DISTINCT FROM 'parceiro'
     OR EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
    RAISE EXCEPTION 'FALHOU: com parceiro, saiu nota';
  END IF;
  IF (SELECT n.estado FROM private.brizu_notas n WHERE n.id = v_nota) IS DISTINCT FROM 'emitida'
     OR v_j->>'situacao' IS DISTINCT FROM 'quero_emitir' OR (v_j->>'parceiro')::boolean IS NOT TRUE OR (v_j->>'tem_emitida')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: com parceiro: %', v_j;
  END IF;
  -- a que estava com o emissor quando veio o "sim": o resultado é gravado, e a dona lê qual nota saiu. A de antes não entra
  UPDATE private.brizu_notas SET emitida_em = now() - interval '1 day' WHERE id = v_nota;
  IF jsonb_array_length(public.brizu_nota_resposta_ver(v_loja, v_dona)->'sairam_depois') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FALHOU: a nota de antes da resposta foi dada como saída depois';
  END IF;
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, false);
  IF public.brizu_nota_pedir(v_loja, v_comandas[3], v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'FALHOU: pedir a terceira'; END IF;
  SELECT r.id, r.reserva INTO v_nota, v_reserva FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja;
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, true);
  IF (public.brizu_nota_resposta_ver(v_loja, v_dona)->>'com_o_emissor')::int IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'FALHOU: não avisou que há nota com o emissor';
  END IF;
  -- o emissor mandou repetir: ela não chegou lá, então volta à fila e para, por causa do "sim"
  BEGIN
    PERFORM public.brizu_nota_resultado(v_nota, v_reserva, 'repetir', 'sem_resposta', NULL, NULL, 0);
    UPDATE private.brizu_notas SET proxima_em = now() WHERE id = v_nota;
    IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) r WHERE r.shop_id = v_loja) THEN
      RAISE EXCEPTION 'FALHOU: com parceiro, a nota que não tinha chegado ao emissor saiu na nova tentativa';
    END IF;
    IF (SELECT n.estado FROM private.brizu_notas n WHERE n.id = v_nota) IS DISTINCT FROM 'recusada' THEN
      RAISE EXCEPTION 'FALHOU: a nota que voltou à fila não parou';
    END IF;
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  -- desta vez, o emissor emitiu
  IF public.brizu_nota_resultado(v_nota, v_reserva, 'emitida', NULL, NULL, gen_random_uuid(), 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: a nota que saiu ficou sem registro';
  END IF;
  v_j := public.brizu_nota_resposta_ver(v_loja, v_dona);
  IF v_j->'sairam_depois'->0->>'comanda_id' IS DISTINCT FROM v_comandas[3]::text OR jsonb_array_length(v_j->'sairam_depois') IS DISTINCT FROM 1
     OR (v_j->>'com_o_emissor')::int IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FALHOU: a dona não lê qual nota saiu durante a resposta: %', v_j;
  END IF;
  IF public.brizu_nota_ver(v_loja, v_comandas[3], v_dona)->>'recusa' IS DISTINCT FROM 'parceiro'
     OR (public.brizu_nota_ver(v_loja, v_comandas[3], v_dona)->>'pode_cancelar')::boolean IS NOT TRUE
     OR public.brizu_cancelamento_pedir(v_loja, v_nota, v_dona, 'erro', 'Saiu sem separar a parte do parceiro') IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a dona não consegue cancelar a nota que saiu';
  END IF;
  -- responder "sim" de novo não muda desde quando vale
  UPDATE private.brizu_nota_respostas SET parceiro_em = now() - interval '2 days' WHERE shop_id = v_loja;
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, true);
  IF (SELECT r.parceiro_em FROM private.brizu_nota_respostas r WHERE r.shop_id = v_loja) IS DISTINCT FROM now() - interval '2 days' THEN
    RAISE EXCEPTION 'FALHOU: repetir a resposta mudou a data dela';
  END IF;
  -- mudar só a situação não apaga a resposta do parceiro
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, 'ja_emito', NULL);
  IF (public.brizu_nota_resposta_ver(v_loja, v_dona)->>'parceiro')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: a situação apagou a resposta do parceiro';
  END IF;

  -- a emissão de verdade: hoje a tabela não aceita. Tirando essa regra, sobra a trava da resposta
  ALTER TABLE private.brizu_emissor_da_loja DROP CONSTRAINT brizu_emissor_da_loja_ambiente_check;
  FOREACH v_f IN ARRAY ARRAY['com parceiro', 'sem resposta'] LOOP
    IF v_f = 'sem resposta' THEN UPDATE private.brizu_nota_respostas SET parceiro = NULL WHERE shop_id = v_loja; END IF;
    v_barrou := false;
    BEGIN
      UPDATE private.brizu_emissor_da_loja SET ambiente = 'producao' WHERE shop_id = v_loja;
    EXCEPTION WHEN check_violation THEN v_barrou := true;
    END;
    IF NOT v_barrou THEN RAISE EXCEPTION 'FALHOU: ligou a emissão de verdade %', v_f; END IF;
  END LOOP;
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, false);
  UPDATE private.brizu_emissor_da_loja SET ambiente = 'producao' WHERE shop_id = v_loja;
  -- passou a ter parceiro com a emissão de verdade ligada: a chave ainda pode ser trocada, e a comanda não emite
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, NULL, true);
  UPDATE private.brizu_emissor_da_loja SET final_da_chave = '2222' WHERE shop_id = v_loja;
  IF public.brizu_nota_pedir(v_loja, v_comandas[4], v_dona, NULL, NULL) IS DISTINCT FROM 'parceiro' THEN
    RAISE EXCEPTION 'FALHOU: com parceiro e emissão de verdade';
  END IF;

  FOREACH v_f IN ARRAY ARRAY['public.brizu_nota_resposta_ver(uuid, uuid)', 'public.brizu_nota_resposta_gravar(uuid, uuid, text, boolean)'] LOOP
    IF has_function_privilege('anon', v_f, 'EXECUTE') OR has_function_privilege('authenticated', v_f, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALHOU: a API executa %', v_f;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
