-- R66 (20261124003603): quem baixa e quem lista a nota fiscal, o registro obrigatório, o limite e o suporte recusado.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Os papéis, um por conexão nova, e o limite com dois pedidos juntos: tests/sql/entrega-da-nota-conexoes.sh.
-- Contraprova: sem a primeira recusa, sem o corte da ficha, com pedida_em no lugar da data mais antiga, sem o filtro de
-- produção, ou com o registro depois da resposta, este arquivo REPROVA.
BEGIN;

CREATE FUNCTION pg_temp.como(_quem uuid, _sql text, _sessao uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _quem, 'role', 'authenticated', 'session_id', _sessao)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  EXECUTE _sql INTO r;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.baixar(_quem uuid, _nota uuid, _tipo text DEFAULT 'pdf', _sessao uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r->>'ok' = 'true' THEN 'ok' ELSE r->>'porque' END
    FROM (SELECT pg_temp.como(_quem, format('SELECT public.brizu_nota_baixar(%L, %L)', _nota, _tipo), _sessao) AS r) x;
$$;
CREATE FUNCTION pg_temp.lista(_quem uuid) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg((n->>'id')::uuid ORDER BY n->>'id'), '{}')
    FROM jsonb_array_elements(pg_temp.como(_quem, 'SELECT public.brizu_minhas_notas()')->'notas') n;
$$;
-- uma nota emitida, com os arquivos, de uma comanda aberta em _aberta
CREATE FUNCTION pg_temp.nota(_loja uuid, _ficha uuid, _ambiente text, _aberta timestamptz DEFAULT now(), _horario uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_comanda uuid; v_nota uuid;
BEGIN
  INSERT INTO public.comandas (shop_id, client_id, appointment_id, status, total_cents, opened_at, created_at, closed_at)
  VALUES (_loja, _ficha, _horario, 'closed', 8000, _aberta, _aberta, now()) RETURNING id INTO v_comanda;
  INSERT INTO private.brizu_notas (shop_id, comanda_id, client_id, emissor, ambiente, estado, cnpj_prestador, valor_centavos,
                                   descricao, dia_do_servico, id_no_emissor, emitida_em)
  VALUES (_loja, v_comanda, _ficha, 'motor_brizu', _ambiente, 'emitida', '11222333000181', 8000, 'Corte', current_date,
          gen_random_uuid(), now()) RETURNING id INTO v_nota;
  INSERT INTO private.brizu_nota_arquivos (nota_id) VALUES (v_nota);
  PERFORM public.brizu_nota_guardar(v_nota, '<NFSe/>', encode('%PDF-1.7'::bytea, 'base64'), '123');
  RETURN v_nota;
END $$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();   -- dona da ficha
  v_herdou constant uuid := gen_random_uuid();   -- herdou o número: ficha com corte
  v_agendou constant uuid := gen_random_uuid();   -- agendou para a cliente
  v_estranho constant uuid := gen_random_uuid();
  v_suporte constant uuid := gen_random_uuid();   -- session_id aberto pelo suporte
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_ficha_h uuid; v_ficha_2 uuid; v_horario uuid; v_horario_velho uuid;
  v_nota uuid; v_teste uuid; v_velha uuid; v_nova uuid; v_do_horario_velho uuid; v_sem_arquivo uuid; v_j jsonb; v_falta text;
  v_ontem constant timestamptz := now() - interval '1 day'; v_antes constant timestamptz := now() - interval '40 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'entrega-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_cliente, v_herdou, v_agendou, v_estranho]) AS u;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_dona, 'Estúdio Entrega', 'prova-entrega-' || replace(v_dona::text, '-', ''), ARRAY['salao']) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Bia', '11955550001') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, auth_user_id, name, phone) VALUES (v_loja, v_herdou, 'Antiga', '11955550002') RETURNING id INTO v_ficha_h;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Outra', '11955550003') RETURNING id INTO v_ficha_2;
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone) VALUES (v_ficha_h, v_herdou, v_ontem, true);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() - interval '2 hours', now() - interval '1 hour', 'completed', 80, v_agendou)
  RETURNING id INTO v_horario;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_ficha_h, now() - interval '4 hours', now() - interval '3 hours', 'completed', 80, v_antes)
  RETURNING id INTO v_horario_velho;
  v_nota := pg_temp.nota(v_loja, v_ficha, 'producao', now(), v_horario);
  v_teste := pg_temp.nota(v_loja, v_ficha, 'homologacao');
  v_velha := pg_temp.nota(v_loja, v_ficha_h, 'producao', v_antes);
  v_nova := pg_temp.nota(v_loja, v_ficha_h, 'producao');
  v_do_horario_velho := pg_temp.nota(v_loja, v_ficha_h, 'producao', now(), v_horario_velho);
  v_sem_arquivo := pg_temp.nota(v_loja, v_ficha, 'producao');
  UPDATE private.brizu_nota_arquivos SET pdf = NULL WHERE nota_id = v_sem_arquivo;
  SET LOCAL session_replication_role = origin;

  -- a cliente: só a nota de verdade; a de teste não aparece nem se ela souber o id
  IF pg_temp.lista(v_cliente) IS DISTINCT FROM ARRAY(SELECT x FROM unnest(ARRAY[v_nota, v_sem_arquivo]) x ORDER BY x::text) THEN
    RAISE EXCEPTION 'FALHOU: a lista da cliente';
  END IF;
  IF pg_temp.baixar(v_cliente, v_nota) IS DISTINCT FROM 'ok' OR pg_temp.baixar(v_cliente, v_nota, 'xml') IS DISTINCT FROM 'ok'
     OR pg_temp.baixar(v_cliente, v_teste) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_cliente, v_nova) IS DISTINCT FROM 'nao_encontrada' THEN
    RAISE EXCEPTION 'FALHOU: o que a cliente baixa';
  END IF;
  -- a equipe baixa a de teste, e a resposta diz que é de teste
  v_j := pg_temp.como(v_dona, format('SELECT public.brizu_nota_baixar(%L, %L)', v_teste, 'pdf'));
  IF (v_j->>'de_teste')::boolean IS NOT TRUE OR v_j->>'numero' IS DISTINCT FROM '123' OR decode(v_j->>'conteudo', 'base64') IS DISTINCT FROM '%PDF-1.7'::bytea THEN
    RAISE EXCEPTION 'FALHOU: a equipe e a nota de teste: %', v_j;
  END IF;

  -- quem agendou para ela e quem não tem nada com isso: a mesma resposta de uma nota que não existe
  IF pg_temp.baixar(v_agendou, v_nota) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_estranho, v_nota) IS DISTINCT FROM 'nao_encontrada'
     OR pg_temp.baixar(v_estranho, gen_random_uuid()) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(NULL, v_nota) IS DISTINCT FROM 'nao_encontrada'
     OR pg_temp.lista(v_agendou) IS DISTINCT FROM '{}' OR pg_temp.lista(v_estranho) IS DISTINCT FROM '{}'
     OR pg_temp.como(NULL, 'SELECT public.brizu_minhas_notas()') IS DISTINCT FROM '{"ok": false, "notas": [], "downloads": []}'::jsonb THEN
    RAISE EXCEPTION 'FALHOU: quem não é da nota';
  END IF;
  -- tipo estranho ou nulo nunca vira arquivo, e a nota sem PDF diz isso
  IF pg_temp.baixar(v_dona, v_nota, 'PDF') IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_dona, v_nota, NULL) IS DISTINCT FROM 'nao_encontrada'
     OR pg_temp.baixar(v_dona, NULL) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_cliente, v_sem_arquivo) IS DISTINCT FROM 'sem_arquivo' THEN
    RAISE EXCEPTION 'FALHOU: tipo ou arquivo ausente';
  END IF;

  -- quem herdou o número: só o atendimento marcado e aberto depois da ligação, mesmo com a nota pedida hoje
  IF pg_temp.lista(v_herdou) IS DISTINCT FROM ARRAY[v_nova] OR pg_temp.baixar(v_herdou, v_velha) IS DISTINCT FROM 'nao_encontrada'
     OR pg_temp.baixar(v_herdou, v_do_horario_velho) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_herdou, v_nova) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a ficha herdada';
  END IF;
  UPDATE private.brizu_ficha_ligada SET confirmada_em = now() WHERE client_id = v_ficha_h;
  IF cardinality(pg_temp.lista(v_herdou)) IS DISTINCT FROM 3 OR pg_temp.baixar(v_herdou, v_velha) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a ficha confirmada pela gerência';
  END IF;

  -- a comanda passou para outra ficha: a conta antiga perde a nota
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET client_id = v_ficha_2 WHERE id = (SELECT comanda_id FROM private.brizu_notas WHERE id = v_nova);
  SET LOCAL session_replication_role = origin;
  IF v_nova = ANY (pg_temp.lista(v_herdou)) THEN RAISE EXCEPTION 'FALHOU: a comanda mudou de ficha e a nota ficou'; END IF;

  -- cancelada continua com a cliente, dizendo que foi cancelada; em conferência, não aparece
  UPDATE private.brizu_notas SET estado = 'cancelada' WHERE id = v_nota;
  IF NOT v_nota = ANY (pg_temp.lista(v_cliente)) THEN RAISE EXCEPTION 'FALHOU: a nota cancelada sumiu'; END IF;
  UPDATE private.brizu_notas SET estado = 'conferindo' WHERE id = v_nota;
  IF v_nota = ANY (pg_temp.lista(v_cliente)) THEN RAISE EXCEPTION 'FALHOU: nota em conferência apareceu'; END IF;
  UPDATE private.brizu_notas SET estado = 'emitida' WHERE id = v_nota;

  -- a sessão aberta pelo suporte, na conta da dona ou da cliente, é recusada, inclusive depois de encerrada
  INSERT INTO private.brizu_sessoes_de_suporte (user_id, shop_id, ator, ator_sessao, motivo, session_id, vale_ate)
  VALUES (v_dona, v_loja, v_estranho, gen_random_uuid(), 'prova', v_suporte, now() + interval '1 hour');
  IF pg_temp.baixar(v_dona, v_nota, 'pdf', v_suporte) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_cliente, v_nota, 'pdf', v_suporte) IS DISTINCT FROM 'nao_encontrada'
     OR pg_temp.como(v_cliente, 'SELECT public.brizu_minhas_notas(true)', v_suporte)->>'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'FALHOU: o suporte leu a nota';
  END IF;
  UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE session_id = v_suporte;
  IF pg_temp.baixar(v_dona, v_nota, 'pdf', v_suporte) IS DISTINCT FROM 'nao_encontrada' OR pg_temp.baixar(v_dona, v_nota, 'pdf', gen_random_uuid()) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: o suporte encerrado, ou a sessão da própria pessoa';
  END IF;

  -- cada download da cliente está registrado, e ela leva as próprias datas; recusa não registra
  IF (SELECT array_agg(d.tipo || ':' || d.como ORDER BY d.id) FROM private.brizu_nota_downloads d WHERE d.quem = v_cliente)
       IS DISTINCT FROM ARRAY['pdf:cliente', 'xml:cliente']
     OR EXISTS (SELECT 1 FROM private.brizu_nota_downloads d WHERE d.quem IN (v_estranho, v_agendou))
     OR (SELECT count(*) FROM private.brizu_nota_downloads d WHERE d.quem = v_dona AND d.como = 'equipe') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'FALHOU: o registro dos downloads';
  END IF;
  IF jsonb_array_length(pg_temp.como(v_cliente, 'SELECT public.brizu_minhas_notas(true)')->'downloads') IS DISTINCT FROM 2
     OR jsonb_array_length(pg_temp.como(v_cliente, 'SELECT public.brizu_minhas_notas()')->'downloads') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FALHOU: os downloads da própria conta';
  END IF;
  -- o nome e o documento da nota só saem na exportação: o histórico não os mostra, e não os recebe
  UPDATE private.brizu_notas SET nome_na_nota = 'Cliente Nota', cpf_ou_cnpj = '52998224725' WHERE id = v_nota;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.como(v_cliente, 'SELECT public.brizu_minhas_notas(true)')->'notas') x
                  WHERE x->>'id' = v_nota::text AND x->>'cpf_ou_cnpj' = '52998224725' AND x->>'nome_na_nota' = 'Cliente Nota')
     OR pg_temp.como(v_cliente, 'SELECT public.brizu_minhas_notas()')::text ~ 'cpf_ou_cnpj|nome_na_nota|52998224725' THEN
    RAISE EXCEPTION 'FALHOU: o documento da nota na exportação e no histórico';
  END IF;

  -- o limite por hora, e a hora seguinte
  INSERT INTO private.brizu_nota_downloads (nota_id, quem, tipo, como)
  SELECT v_nota, v_cliente, 'pdf', 'cliente' FROM generate_series(1, 57);
  IF pg_temp.baixar(v_cliente, v_nota) IS DISTINCT FROM 'ok' OR pg_temp.baixar(v_cliente, v_nota) IS DISTINCT FROM 'limite' OR pg_temp.baixar(v_dona, v_nota) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: o limite por pessoa';
  END IF;
  UPDATE private.brizu_nota_downloads SET baixada_em = now() - interval '61 minutes' WHERE quem = v_cliente;
  IF pg_temp.baixar(v_cliente, v_nota) IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'FALHOU: a hora passou e o limite ficou'; END IF;

  -- 12 meses, na rotina de descarte que já existe
  UPDATE private.brizu_nota_downloads SET baixada_em = now() - interval '13 months' WHERE quem = v_cliente;
  UPDATE private.brizu_nota_downloads SET baixada_em = now() - interval '11 months' WHERE quem = v_dona;
  v_j := private.brizu_descartar_vencidos();
  IF v_j->'falhas' IS DISTINCT FROM '{}'::jsonb OR EXISTS (SELECT 1 FROM private.brizu_nota_downloads WHERE quem = v_cliente)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_nota_downloads WHERE quem = v_dona) THEN
    RAISE EXCEPTION 'FALHOU: o prazo do registro: %', v_j;
  END IF;
  -- a lista de prazos é uma só: os das outras migrações continuam nela, inteiros
  SELECT string_agg(x.linha, ' | ') INTO v_falta
    FROM (VALUES
      ('public.wa_otp_codes', $l$('public.wa_otp_codes', 'expires_at < pg_catalog.now() - interval ''1 hour'''),$l$),
      ('public.passkey_challenges', $l$('public.passkey_challenges', 'expires_at < pg_catalog.now() - interval ''1 hour'''),$l$),
      ('public.device_tokens', $l$('public.device_tokens', 'NOT is_active'),$l$),
      ('public.error_logs', $l$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),$l$),
      ('private.brizu_r49_antes', $l$('private.brizu_r49_antes', 'gravado_em < pg_catalog.now() - interval ''30 days'''),$l$),
      ('private.brizu_r49_provas_antes', $l$('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days''')$l$),
      ('private.brizu_conta_guardada', $l$('private.brizu_conta_guardada', 'guardada_em < pg_catalog.now() - interval ''12 months'''),$l$),
      ('private.brizu_email_a_confirmar', $l$('private.brizu_email_a_confirmar', 'expira_em < pg_catalog.now() - interval ''1 hour'''),$l$),
      ('private.brizu_avisos_por_email', $l$('private.brizu_avisos_por_email', 'criado_em < pg_catalog.now() - interval ''30 days'''),$l$),
      ('private.brizu_aparelhos', $l$('private.brizu_aparelhos', 'visto_em < pg_catalog.now() - interval ''12 months'''),$l$),
      ('private.brizu_resgates', $l$('private.brizu_resgates', 'estado IN (''concluido'', ''recusado'', ''cancelado'', ''vencido'') AND coalesce(trava_ate, encerrado_em) < pg_catalog.now() - interval ''6 months'''),$l$)
    ) AS x(tabela, linha)
   WHERE to_regclass(x.tabela) IS NOT NULL
     AND position(x.linha IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'private.brizu_descartar_vencidos(integer)'::regprocedure)) = 0;
  IF v_falta IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: prazo de outra migração sumiu do descarte: %', v_falta; END IF;
  -- a conta excluída solta o registro, que fica sem dizer quem foi
  DELETE FROM auth.users WHERE id = v_herdou;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_nota_downloads WHERE quem IS NULL AND nota_id = v_velha) THEN
    RAISE EXCEPTION 'FALHOU: a exclusão da conta e o registro';
  END IF;

  -- sem conseguir registrar, não há arquivo
  ALTER TABLE private.brizu_nota_downloads ADD CONSTRAINT prova_recusa CHECK (false) NOT VALID;
  BEGIN
    PERFORM pg_temp.baixar(v_dona, v_nota);
    RAISE EXCEPTION 'FALHOU: baixou sem registro';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  ALTER TABLE private.brizu_nota_downloads DROP CONSTRAINT prova_recusa;

  -- o número só entra se parecer número, e só com o XML que ficou guardado
  UPDATE private.brizu_nota_arquivos SET xml = NULL, numero = NULL WHERE nota_id = v_nota;
  PERFORM public.brizu_nota_guardar(v_nota, NULL, NULL, '9');
  PERFORM public.brizu_nota_guardar(v_nota, '<a/>', NULL, '12; DROP');
  PERFORM public.brizu_nota_guardar(v_nota, '<b/>', NULL, '7');
  IF (SELECT a.xml || coalesce(a.numero, '-') FROM private.brizu_nota_arquivos a WHERE a.nota_id = v_nota) IS DISTINCT FROM '<a/>-' THEN
    RAISE EXCEPTION 'FALHOU: número estranho, ou de um XML que não é o guardado';
  END IF;

  IF has_function_privilege('anon', 'public.brizu_nota_baixar(uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_minhas_notas(boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.brizu_nota_baixar(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_notas_do_titular(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_nota_guardar(uuid, text, text, text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.brizu_nota_downloads', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_nota_downloads', 'SELECT, DELETE') THEN
    RAISE EXCEPTION 'FALHOU: permissão sobrando';
  END IF;
END $$;

ROLLBACK;
