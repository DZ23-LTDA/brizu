-- R66 (20261124003607): trocar de CNPJ ou remover a chave não deixa nota em aberto para trás, nem prende a comanda.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: sem a 20261124003607, com a chave de hoje no lugar da chave da nota, com a nota nova saindo pela chave antiga,
-- com a chave de outra conta alcançando nota já enviada, ou sem apagar a chave das encerradas, este arquivo REPROVA.
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_cnpj constant text := '11222333000181';
  v_outro constant text := '11444777000161';
  v_conta constant uuid := gen_random_uuid();
  v_outra_conta constant uuid := gen_random_uuid();
  v_porque constant text := 'O valor saiu errado na nota';
  v_cenario text; v_loja uuid; v_corte uuid; v_ficha uuid; v_c uuid[]; v_n uuid[]; v_versao uuid; v_vale text; v_mesma boolean; v_troca boolean; i int; n record; r record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'chave-' || v_dona || '@teste.invalid');
  SET LOCAL session_replication_role = origin;

  FOREACH v_cenario IN ARRAY ARRAY['troca de CNPJ', 'chave removida', 'chave nova sem teste', 'mesmo CNPJ, outra conta',
                                  'chave nova da mesma conta', 'mesma conta, outro CNPJ'] LOOP
    -- a chave que atende, depois do ataque, a nota que já saiu: só a mesma conta troca
    v_mesma := v_cenario IN ('chave nova da mesma conta', 'mesma conta, outro CNPJ');
    v_troca := v_cenario IN ('troca de CNPJ', 'mesma conta, outro CNPJ');
    v_vale := CASE WHEN v_mesma THEN 'enc1:nova' ELSE 'enc1:velha' END;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
    VALUES (v_dona, 'Estúdio Chave', 'prova-chave-' || gen_random_uuid(), v_cnpj, ARRAY['salao']) RETURNING id INTO v_loja;
    INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '11955553607') RETURNING id INTO v_ficha;
    v_c := '{}'; v_n := '{}';
    FOR i IN 1..8 LOOP
      v_c := v_c || gen_random_uuid();
      INSERT INTO public.comandas (id, shop_id, client_id, status, total_cents, closed_at)
      VALUES (v_c[i], v_loja, v_ficha, 'closed', 8000, now());
      INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents)
      VALUES (v_c[i], v_loja, 'service', v_corte, 'Corte', 8000, 8000);
    END LOOP;
    SET LOCAL session_replication_role = origin;
    PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:velha', '1111', NULL);
    v_versao := (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid;
    PERFORM public.brizu_emissor_testado(v_loja, v_dona, v_versao, NULL, v_cnpj, '060101', v_conta);

    -- 1 sem resposta; 2 emitida sem arquivo; 3 emitida com arquivo e cancelamento pedido; 4 emitida e completa; 5 recusada;
    -- 6 parada, e o emissor já conhece o pedido; 7 sem resposta, com o servidor caído no meio; 8 na fila, nunca enviada
    FOR i IN 1..8 LOOP
      IF public.brizu_nota_pedir(v_loja, v_c[i], v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
        RAISE EXCEPTION 'FALHOU (%): a montagem não pediu a nota %', v_cenario, i;
      END IF;
      v_n := v_n || (SELECT x.id FROM private.brizu_notas x WHERE x.comanda_id = v_c[i]);
    END LOOP;
    UPDATE private.brizu_notas SET proxima_em = now() + interval '1 hour' WHERE id = v_n[8];
    IF EXISTS (SELECT 1 FROM private.brizu_notas x WHERE x.shop_id = v_loja AND x.chave_cifrada IS NOT NULL) THEN
      RAISE EXCEPTION 'FALHOU (%): nota que não saiu já guarda chave', v_cenario;
    END IF;
    FOR n IN SELECT * FROM public.brizu_notas_reservar(20) x WHERE x.shop_id = v_loja LOOP
      IF n.chave_cifrada IS DISTINCT FROM 'enc1:velha' THEN
        RAISE EXCEPTION 'FALHOU (%): chave do envio: %', v_cenario, n;
      END IF;
      i := array_position(v_n, n.id);
      IF i <> 7 THEN
        PERFORM public.brizu_nota_resultado(n.id, n.reserva,
          CASE i WHEN 1 THEN 'incerta' WHEN 5 THEN 'recusada' WHEN 6 THEN 'falta_configurar' ELSE 'emitida' END,
          NULL, NULL, CASE WHEN i IN (2, 3, 4, 6) THEN gen_random_uuid() END, 0);
      END IF;
    END LOOP;
    PERFORM public.brizu_nota_guardar(v_n[u.k], '<NFSe/>', encode('%PDF-1.7'::bytea, 'base64'), '7') FROM unnest(ARRAY[3, 4]) AS u(k);
    IF public.brizu_cancelamento_pedir(v_loja, v_n[3], v_dona, 'erro', v_porque) IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'FALHOU (%): a montagem não pediu o cancelamento', v_cenario;
    END IF;

    -- o ataque
    IF v_cenario = 'chave removida' THEN
      IF public.brizu_emissor_remover(v_loja, v_dona, v_versao) IS DISTINCT FROM 'ok' THEN
        RAISE EXCEPTION 'FALHOU: a montagem não removeu a chave';
      END IF;
    ELSE
      IF v_troca THEN
        UPDATE public.shops SET cnpj = v_outro WHERE id = v_loja;
      END IF;
      PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:nova', '2222', v_versao);
      IF v_cenario <> 'chave nova sem teste' THEN
        PERFORM public.brizu_emissor_testado(v_loja, v_dona, (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid,
                                             NULL, CASE WHEN v_troca THEN v_outro ELSE v_cnpj END, '060101',
                                             CASE WHEN v_mesma THEN v_conta ELSE v_outra_conta END);
      END IF;
    END IF;
    -- a chave nova não é gravada em nota encerrada, nem até a limpeza passar
    IF EXISTS (SELECT 1 FROM private.brizu_notas x WHERE x.id IN (v_n[4], v_n[5]) AND x.chave_cifrada = 'enc1:nova') THEN
      RAISE EXCEPTION 'FALHOU (%): a chave nova foi gravada em nota encerrada', v_cenario;
    END IF;
    -- a limpeza de cada minuto não leva a chave de quem ainda está em aberto, e leva a das encerradas
    PERFORM public.brizu_notas_presas();
    IF (SELECT array_agg(u.k ORDER BY u.k) FROM generate_subscripts(v_n, 1) AS u(k) JOIN private.brizu_notas x ON x.id = v_n[u.k]
         WHERE x.chave_cifrada = v_vale) IS DISTINCT FROM ARRAY[1, 2, 3, 6, 7] THEN
      RAISE EXCEPTION 'FALHOU (%): quem guarda a chave: %', v_cenario, (SELECT array_agg(u.k ORDER BY u.k) FROM generate_subscripts(v_n, 1) AS u(k)
        JOIN private.brizu_notas x ON x.id = v_n[u.k] WHERE x.chave_cifrada IS NOT NULL);
    END IF;

    -- ela não sai pela leitura da comanda
    IF public.brizu_nota_ver(v_loja, v_c[1], v_dona)::text LIKE '%enc1:%' THEN
      RAISE EXCEPTION 'FALHOU (%): a leitura da comanda mostra a chave', v_cenario;
    END IF;
    -- cancelar a nota já completa: só com chave da mesma conta. Sem motivo, nada é gravado além da chave
    IF public.brizu_cancelamento_pedir(v_loja, v_n[4], v_dona, NULL, NULL) IS DISTINCT FROM
         (CASE WHEN v_mesma THEN 'motivo_invalido' ELSE 'falta_configurar' END) THEN
      RAISE EXCEPTION 'FALHOU (%): cancelamento da nota completa', v_cenario;
    END IF;

    -- a conferência continua, com a chave da nota
    UPDATE private.brizu_notas SET proxima_em = now(), reservada_ate = NULL, mudou_em = now() - interval '1 hour' WHERE shop_id = v_loja;
    CREATE TEMP TABLE levadas ON COMMIT DROP AS SELECT * FROM public.brizu_notas_reservar(20) x WHERE x.shop_id = v_loja;
    FOREACH i IN ARRAY ARRAY[1, 7] LOOP
      SELECT * INTO r FROM levadas l WHERE l.id = v_n[i];
      IF r.chave_cifrada IS DISTINCT FROM v_vale OR r.estado IS DISTINCT FROM 'conferindo' THEN
        RAISE EXCEPTION 'FALHOU (%): a nota % ficou sem conferência: %', v_cenario, i, r;
      END IF;
    END LOOP;
    -- enviada e sem chave guardada (de antes da migração): a de hoje pode ser de outra conta, então não vai
    UPDATE private.brizu_notas SET chave_cifrada = NULL, reservada_ate = NULL WHERE id IN (v_n[2], v_n[3], v_n[7]);
    IF EXISTS (SELECT 1 FROM public.brizu_notas_reservar(20) x WHERE x.id = v_n[7])
       OR EXISTS (SELECT 1 FROM public.brizu_notas_a_baixar(20) x WHERE x.id = v_n[2])
       OR EXISTS (SELECT 1 FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja) THEN
      RAISE EXCEPTION 'FALHOU (%): nota enviada foi atendida com a chave de hoje', v_cenario;
    END IF;
    UPDATE private.brizu_notas SET chave_cifrada = v_vale WHERE id IN (v_n[2], v_n[3]);
    -- a parada que o emissor já conhece também: sem isto, a comanda ficava presa
    SELECT * INTO r FROM levadas l WHERE l.id = v_n[6];
    IF r.chave_cifrada IS DISTINCT FROM v_vale THEN
      RAISE EXCEPTION 'FALHOU (%): a nota parada que o emissor conhece: %', v_cenario, r;
    END IF;
    -- a que nunca saiu não vai com chave antiga
    SELECT * INTO r FROM levadas l WHERE l.id = v_n[8];
    IF r.chave_cifrada IS DISTINCT FROM (CASE WHEN v_cenario IN ('mesmo CNPJ, outra conta', 'chave nova da mesma conta') THEN 'enc1:nova' END) THEN
      RAISE EXCEPTION 'FALHOU (%): a nota que nunca saiu: %', v_cenario, r;
    END IF;

    -- o XML e o PDF continuam baixáveis
    SELECT * INTO r FROM public.brizu_notas_a_baixar(20) b WHERE b.id = v_n[2];
    IF r.chave_cifrada IS DISTINCT FROM v_vale OR r.falta_xml IS NOT TRUE OR r.falta_pdf IS NOT TRUE THEN
      RAISE EXCEPTION 'FALHOU (%): arquivo que faltava: %', v_cenario, r;
    END IF;
    PERFORM public.brizu_nota_guardar(v_n[2], '<NFSe/>', encode('%PDF-1.7'::bytea, 'base64'), '8');

    -- o cancelamento aberto também, inclusive depois das 24 horas
    SELECT * INTO r FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja;
    IF r.chave_cifrada IS DISTINCT FROM v_vale THEN
      RAISE EXCEPTION 'FALHOU (%): cancelamento aberto: %', v_cenario, r;
    END IF;
    UPDATE private.brizu_nota_cancelamentos SET ate = now(), reservada_ate = NULL WHERE nota_id = v_n[3];
    PERFORM public.brizu_cancelamentos_sem_definicao();
    PERFORM public.brizu_notas_presas();
    IF public.brizu_cancelamento_pedir(v_loja, v_n[3], v_dona, NULL, NULL) IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'FALHOU (%): não deu para conferir o cancelamento de novo', v_cenario;
    END IF;
    SELECT * INTO r FROM public.brizu_cancelamentos_reservar(20) x WHERE x.shop_id = v_loja;
    IF r.chave_cifrada IS DISTINCT FROM v_vale
       OR public.brizu_cancelamento_resultado(r.id, r.reserva, 'cancelada', NULL, NULL, 0) IS NOT TRUE THEN
      RAISE EXCEPTION 'FALHOU (%): cancelamento conferido de novo: %', v_cenario, r;
    END IF;

    -- o emissor responde, e a comanda se resolve: emitida não aceita outra, recusada aceita
    PERFORM public.brizu_nota_resultado(l.id, l.reserva, CASE WHEN l.id = v_n[1] THEN 'emitida' ELSE 'recusada' END, NULL, NULL,
                                        CASE WHEN l.id = v_n[1] THEN gen_random_uuid() END, 0) FROM levadas l;
    PERFORM public.brizu_nota_guardar(v_n[1], '<NFSe/>', encode('%PDF-1.7'::bytea, 'base64'), '9');
    DROP TABLE levadas;
    IF v_cenario = 'chave removida' THEN
      PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:nova', '2222', NULL);
    END IF;
    IF v_cenario IN ('chave removida', 'chave nova sem teste') THEN
      PERFORM public.brizu_emissor_testado(v_loja, v_dona, (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid,
                                           NULL, v_cnpj, '060101');
    END IF;
    FOR i IN 1..8 LOOP
      IF public.brizu_nota_pedir(v_loja, v_c[i], v_dona, NULL, NULL)
         IS DISTINCT FROM (CASE WHEN i IN (1, 2, 4) THEN 'ja_pedida' ELSE 'ok' END) THEN
        RAISE EXCEPTION 'FALHOU (%): a comanda % ficou presa ou aceitou nota em dobro', v_cenario, i;
      END IF;
    END LOOP;

    -- nada mais a perguntar: o Brizu não fica com a chave antiga
    PERFORM public.brizu_notas_presas();
    IF EXISTS (SELECT 1 FROM private.brizu_notas x WHERE x.shop_id = v_loja AND x.chave_cifrada IS NOT NULL) THEN
      RAISE EXCEPTION 'FALHOU (%): a chave ficou em nota encerrada', v_cenario;
    END IF;
  END LOOP;

  -- a API não chega à fila nem à função nova
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) p, unnest(ARRAY[
          'private.brizu_nota_em_aberto(uuid)', 'public.brizu_notas_reservar(integer)', 'public.brizu_notas_a_baixar(integer)',
          'public.brizu_cancelamentos_reservar(integer)', 'public.brizu_notas_presas()',
          'public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text, uuid)']) f WHERE has_function_privilege(p, f, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FALHOU: a fila ao alcance da API';
  END IF;
END $$;

ROLLBACK;
