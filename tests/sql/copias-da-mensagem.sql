-- O telefone e o texto de uma mensagem não ficam nas filas de envio (migração 20261124003369, R64-C), provado executando:
--   1. envio concluído perde 'to' e 'text' na hora; a linha e a chave de idempotência ficam;
--   2. envio que falhou de vez guarda 7 dias (também a cópia morta) e depois perde; o pendente não é tocado;
--   3. mensagem apagada (12 meses, anonimização) limpa as três cópias na hora, até a pendente;
--   4. "apagar para todos": a mensagem fica sem texto e sem arquivo, o arquivo entra na fila de apagamento, as cópias saem;
--   5. pedido de exclusão limpa na hora as cópias dos envios encerrados do titular;
--   6. o navegador não executa as funções novas;
--   7. a exportação do titular gerada depois do apagamento não traz o texto;
--   8. restaurado um backup anterior, a lista exportada antes reaplica os apagamentos (o SAVEPOINT faz o papel do backup).
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.envio(_loja uuid, _msg uuid, _status text, _quando timestamptz DEFAULT now()) RETURNS uuid
LANGUAGE plpgsql AS $f$
DECLARE
  v_evento uuid;
  v_fila uuid;
  v_dado jsonb := jsonb_build_object('message_id', _msg, 'to', '5561900003369', 'text', 'SEGREDO',
    'caption', 'SEGREDO', 'file_name', 'SEGREDO.pdf');
BEGIN
  INSERT INTO public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, source, idempotency_key, payload)
  VALUES (_loja, 'whatsapp_message', _msg, 'WHATSAPP_REPLY_REQUESTED', 'admin', 'prova3369:' || _msg, v_dado)
  RETURNING id INTO v_evento;
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at, processed_at)
  VALUES (_loja, v_evento, 'WHATSAPP_REPLY_REQUESTED', _msg, 'whatsapp', 'PENDING', v_dado, _quando, _quando)
  RETURNING id INTO v_fila;
  IF _status <> 'PENDING' THEN
    UPDATE public.outbox_events SET status = _status::public.outbox_status WHERE id = v_fila;
  END IF;
  IF _status IN ('FAILED', 'DEAD_LETTER') THEN
    INSERT INTO public.dead_letter_events (tenant_id, outbox_event_id, event_type, payload, attempt_count, created_at)
    VALUES (_loja, v_fila, 'WHATSAPP_REPLY_REQUESTED', v_dado, 5, _quando);
  END IF;
  RETURN v_fila;
END $f$;

-- em quantas das três cópias o envio ainda guarda telefone ou texto
CREATE FUNCTION pg_temp.copias(_fila uuid) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM (
    SELECT o.payload FROM public.outbox_events o WHERE o.id = _fila
    UNION ALL SELECT d.payload FROM public.domain_events d JOIN public.outbox_events o ON o.event_id = d.id WHERE o.id = _fila
    UNION ALL SELECT l.payload FROM public.dead_letter_events l WHERE l.outbox_event_id = _fila) x
  WHERE x.payload ?| ARRAY['to', 'text', 'caption', 'file_name'];
$f$;

DO $$
DECLARE
  v_loja uuid;
  v_dono uuid;
  v_conv uuid;
  v_ficha uuid;
  m uuid[] := ARRAY[]::uuid[];
  v_id uuid;
  v_ok uuid; v_falhou uuid; v_velho uuid; v_pendente uuid; v_apagada uuid; v_todos uuid; v_pedido uuid;
  v_caminho text;
  c record;
  i integer;
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dono FROM public.shops s ORDER BY s.created_at LIMIT 1;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Prova 3369', '61900003369') RETURNING id INTO v_ficha;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
  VALUES (v_loja, '5561900003369', 'Prova', v_ficha) RETURNING id INTO v_conv;
  FOR i IN 1..7 LOOP
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id)
    VALUES (v_conv, v_loja, 'outbound', 'SEGREDO ' || i, 'prova3369-' || i) RETURNING id INTO v_id;
    m := m || v_id;
  END LOOP;

  v_ok := pg_temp.envio(v_loja, m[1], 'DELIVERED');
  IF pg_temp.copias(v_ok) <> 0 THEN RAISE EXCEPTION '1: envio concluído ainda guarda conteúdo (%)', pg_temp.copias(v_ok); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.domain_events WHERE idempotency_key = 'prova3369:' || m[1] AND payload ? 'message_id') THEN
    RAISE EXCEPTION '1: a linha e a chave de idempotência têm de ficar';
  END IF;

  v_falhou := pg_temp.envio(v_loja, m[2], 'DEAD_LETTER', now() - interval '6 days');
  v_velho := pg_temp.envio(v_loja, m[3], 'DEAD_LETTER', now() - interval '8 days');
  v_pendente := pg_temp.envio(v_loja, m[4], 'PENDING', now() - interval '8 days');
  PERFORM public.brizu_limpar_conteudo_dos_envios(1000);
  IF pg_temp.copias(v_falhou) <> 3 THEN RAISE EXCEPTION '2: falha de 6 dias tem de guardar até os 7 (%)', pg_temp.copias(v_falhou); END IF;
  IF pg_temp.copias(v_velho) <> 0 THEN RAISE EXCEPTION '2: falha de 8 dias ainda guarda (%)', pg_temp.copias(v_velho); END IF;
  IF pg_temp.copias(v_pendente) <> 2 THEN RAISE EXCEPTION '2: envio pendente foi tocado (%)', pg_temp.copias(v_pendente); END IF;

  v_apagada := pg_temp.envio(v_loja, m[5], 'PENDING');
  DELETE FROM public.whatsapp_messages WHERE id = m[5];
  IF pg_temp.copias(v_apagada) <> 0 THEN RAISE EXCEPTION '3: mensagem apagada deixou cópia'; END IF;

  v_todos := pg_temp.envio(v_loja, m[6], 'DEAD_LETTER');
  v_caminho := v_loja || '/' || v_conv || '/foto.jpg';
  UPDATE public.whatsapp_messages
     SET media_type = 'image', media_url = 'dz23-media:v1:' || rtrim(translate(replace(encode(convert_to(
           jsonb_build_object('version', 1, 'bucket', 'whatsapp-media', 'shopId', v_loja, 'path', v_caminho)::text, 'utf8'),
           'base64'), E'\n', ''), '+/', '-_'), '=')
   WHERE id = m[6];
  -- a prévia da última mensagem nem sempre é o começo do texto (link mascarado, reticências)
  UPDATE public.whatsapp_conversations SET last_message_preview = 'resumo do SEGREDO 6…', ai_memory_summary = 'com o segredo'
   WHERE id = v_conv;
  IF public.brizu_apagar_mensagem_para_todos(v_loja, 'prova3369-6') <> 1 THEN RAISE EXCEPTION '4: não achou a mensagem'; END IF;
  SELECT * INTO c FROM public.whatsapp_messages WHERE id = m[6];
  IF c.body IS NOT NULL OR c.media_url IS NOT NULL OR c.apagada_em IS NULL THEN
    RAISE EXCEPTION '4: a mensagem guarda conteúdo (% / %)', c.body, c.media_url;
  END IF;
  IF pg_temp.copias(v_todos) <> 0 THEN RAISE EXCEPTION '4: apagar para todos deixou cópia'; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.lgpd_arquivos_a_apagar WHERE bucket = 'whatsapp-media' AND caminho = v_caminho) THEN
    RAISE EXCEPTION '4: o arquivo não entrou na fila';
  END IF;
  -- a reentrega do mesmo evento (upsert da entrada) e a transcrição atrasada não trazem o conteúdo de volta
  UPDATE public.whatsapp_messages SET body = 'VOLTOU', media_url = 'https://exemplo/volta', apagada_em = NULL WHERE id = m[6];
  SELECT * INTO c FROM public.whatsapp_messages WHERE id = m[6];
  IF c.body IS NOT NULL OR c.media_url IS NOT NULL OR c.apagada_em IS NULL THEN
    RAISE EXCEPTION '4: a mensagem apagada voltou (%)', c.body;
  END IF;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.ai_memory_summary IS NOT NULL OR c.last_message_preview ~ 'SEGREDO 6' THEN
    RAISE EXCEPTION '4: resumo ou prévia guardam o texto apagado (% / %)', c.last_message_preview, c.ai_memory_summary;
  END IF;
  IF public.brizu_apagar_mensagem_para_todos(gen_random_uuid(), 'prova3369-1') <> 0
     OR (SELECT body FROM public.whatsapp_messages WHERE id = m[1]) IS NULL THEN
    RAISE EXCEPTION '4: apagou mensagem de outro estabelecimento';
  END IF;
  -- apagada uma antiga, a prévia da mais nova fica
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id, created_at)
  VALUES (v_conv, v_loja, 'outbound', 'SEGREDO velho', 'prova3369-velha', now() - interval '1 hour'),
         (v_conv, v_loja, 'outbound', 'mensagem nova', 'prova3369-nova', now() + interval '1 minute');
  UPDATE public.whatsapp_conversations SET last_message_preview = 'mensagem nova' WHERE id = v_conv;
  PERFORM public.brizu_apagar_mensagem_para_todos(v_loja, 'prova3369-velha');
  IF (SELECT last_message_preview FROM public.whatsapp_conversations WHERE id = v_conv) <> 'mensagem nova' THEN
    RAISE EXCEPTION '4: apagar uma antiga mexeu na prévia da mais nova';
  END IF;

  v_pedido := pg_temp.envio(v_loja, m[7], 'DEAD_LETTER');
  INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em)
  VALUES (v_dono, v_loja, 'Prova', v_ficha, now() + interval '15 days');
  IF pg_temp.copias(v_pedido) <> 0 THEN RAISE EXCEPTION '5: pedido de exclusão deixou cópia de envio encerrado'; END IF;
  IF pg_temp.copias(v_pendente) <> 2 THEN RAISE EXCEPTION '5: o pedido não mexe no que ainda vai sair'; END IF;

  IF has_function_privilege('authenticated', 'public.brizu_apagar_mensagem_para_todos(uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_apagar_mensagem_para_todos(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_limpar_conteudo_dos_envios(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '6: o navegador executa as funções novas';
  END IF;
END $$;


-- 7 e 8
SELECT s.id AS loja, s.owner_id AS dono FROM public.shops s ORDER BY s.created_at LIMIT 1 \gset
SELECT gen_random_uuid() AS titular \gset
INSERT INTO auth.users (id, email) VALUES (:'titular', 'prova-3369-' || :'titular' || '@teste.invalid');
INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
VALUES (:'loja', 'Titular 3369', '61900003370', :'titular') RETURNING id AS ficha \gset
INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
VALUES (:'loja', '5561900003370', 'Titular', :'ficha') RETURNING id AS conv \gset
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id)
VALUES (:'conv', :'loja', 'inbound', 'SEGREDO-APAGADA', 'prova3369-exp') RETURNING id AS msg \gset
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id)
VALUES (:'conv', :'loja', 'inbound', 'SEGREDO-DA-FICHA', 'prova3369-ficha') RETURNING id AS msg2 \gset
SELECT position('SEGREDO-APAGADA' in public.exportar_dados_do_titular(:'titular', '203.0.113.9', 'teste/1.0')::text) AS antes \gset
SELECT gen_random_uuid() AS excluida, gen_random_uuid() AS pedido_conta \gset
INSERT INTO auth.users (id, email) VALUES (:'excluida', 'prova-3369-' || :'excluida' || '@teste.invalid');
SELECT set_config('prova.excluida', :'excluida', true), set_config('prova.antes', :'antes', true), set_config('prova.msg', :'msg', true), set_config('prova.msg2', :'msg2', true),
       set_config('prova.ficha', :'ficha', true), set_config('prova.titular', :'titular', true);

SAVEPOINT backup;
SELECT public.brizu_apagar_mensagem_para_todos(:'loja', 'prova3369-exp');
DO $$
BEGIN
  IF current_setting('prova.antes')::integer = 0 THEN RAISE EXCEPTION '7: a exportação nem trazia a mensagem'; END IF;
  IF position('SEGREDO-APAGADA' in public.exportar_dados_do_titular(
       current_setting('prova.titular')::uuid, '203.0.113.9', 'teste/1.0')::text) > 0 THEN
    RAISE EXCEPTION '7: a exportação depois do apagamento traz o texto';
  END IF;
END $$;
INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em)
VALUES (:'titular', :'loja', 'Prova', :'ficha', now() + interval '15 days') RETURNING id AS pedido \gset
SELECT public.lgpd_anonimizar_ficha(:'dono', :'pedido');
INSERT INTO public.account_deletion_requests (id, user_id, tipo)
VALUES (:'pedido_conta', :'excluida', 'imediata');
SELECT public.excluir_conta_de_cliente(:'excluida', :'pedido_conta');
-- quem desistiu não entra na lista
INSERT INTO public.account_deletion_requests (user_id, tipo, status, desistencia, completed_at)
VALUES (:'titular', 'pendente', 'cancelada', 'desistiu', now());
SELECT private.brizu_exportar_apagamentos(now() - interval '1 hour')::text AS lista \gset
ROLLBACK TO SAVEPOINT backup;

SELECT set_config('prova.lista', :'lista', true);
DO $$
DECLARE
  r jsonb;
  _ficha text;
BEGIN
  IF (SELECT body FROM public.whatsapp_messages WHERE id = current_setting('prova.msg')::uuid) IS DISTINCT FROM 'SEGREDO-APAGADA' THEN
    RAISE EXCEPTION '8: o "backup" não devolveu o texto; o ensaio não prova nada';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = current_setting('prova.excluida')::uuid) THEN
    RAISE EXCEPTION '8: o "backup" não devolveu a conta; o ensaio não prova nada';
  END IF;
  IF current_setting('prova.lista') ~ 'SEGREDO|61900003370|Titular|@teste' THEN
    RAISE EXCEPTION '8: a lista exportada leva dado pessoal';
  END IF;
  IF (current_setting('prova.lista')::jsonb -> 'contas')::text ~ current_setting('prova.titular')
     OR (current_setting('prova.lista')::jsonb -> 'contas')::text !~ current_setting('prova.excluida') THEN
    RAISE EXCEPTION '8: a lista tem de levar a conta excluída (mesmo a apagada na hora) e não a de quem desistiu';
  END IF;
  r := private.brizu_reaplicar_apagamentos(current_setting('prova.lista')::jsonb);
  IF jsonb_array_length(r -> 'falhas') <> 0 THEN RAISE EXCEPTION '8: reaplicação com falhas: %', r; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = current_setting('prova.excluida')::uuid) THEN
    RAISE EXCEPTION '8: a conta excluída voltou e continua (%)', r;
  END IF;
  -- na cópia antiga a pessoa ainda tinha estabelecimento: não sai sozinha, e a restauração acusa
  r := private.brizu_reaplicar_apagamentos(jsonb_build_object('contas', jsonb_build_array(jsonb_build_object(
         'pedido_id', gen_random_uuid(), 'tipo', 'pendente',
         'user_id', (SELECT owner_id FROM public.shops ORDER BY created_at LIMIT 1))),
         'mensagens', '[]'::jsonb, 'fichas', '[]'::jsonb));
  IF r -> 'falhas' -> 0 ->> 'erro' IS DISTINCT FROM 'loja'
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = (SELECT owner_id FROM public.shops ORDER BY created_at LIMIT 1)) THEN
    RAISE EXCEPTION '8: dona de estabelecimento tinha de ficar em falhas (%)', r;
  END IF;
  -- pedido da lista com o mesmo id e de outra conta: nada se apaga
  INSERT INTO public.account_deletion_requests (id, user_id, tipo, status, completed_at)
  VALUES ('00000000-0000-4000-8000-000000003369', gen_random_uuid(), 'imediata', 'concluida', now());
  r := private.brizu_reaplicar_apagamentos(jsonb_build_object('contas', jsonb_build_array(jsonb_build_object(
         'pedido_id', '00000000-0000-4000-8000-000000003369', 'tipo', 'imediata',
         'user_id', current_setting('prova.titular'))), 'mensagens', '[]'::jsonb, 'fichas', '[]'::jsonb));
  IF r -> 'falhas' -> 0 ->> 'erro' IS DISTINCT FROM 'nao_encontrado'
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = current_setting('prova.titular')::uuid) THEN
    RAISE EXCEPTION '8: pedido de outra conta apagou ou não acusou (%)', r;
  END IF;
  r := private.brizu_reaplicar_apagamentos(current_setting('prova.lista')::jsonb);
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages
              WHERE id IN (current_setting('prova.msg')::uuid, current_setting('prova.msg2')::uuid) AND body ~ 'SEGREDO') THEN
    RAISE EXCEPTION '8: o texto continua depois de reaplicar (%)', r;
  END IF;
  IF (SELECT anonimizada_em FROM public.clients WHERE id = current_setting('prova.ficha')::uuid) IS NULL THEN
    RAISE EXCEPTION '8: a ficha anonimizada voltou (%)', r;
  END IF;
  -- a segunda volta não refaz nada, e diz por quê: a soma fecha com o tamanho da lista
  IF r -> 'puladas' -> 'contas' ->> 'ja_apagada' IS DISTINCT FROM '1'
     OR r -> 'puladas' -> 'fichas' ->> 'ja_apagada' IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION '8: a conta e a ficha já apagadas não foram contadas (%)', r;
  END IF;
  r := private.brizu_reaplicar_apagamentos(jsonb_build_object('mensagens', '[]'::jsonb,
         'contas', jsonb_build_array(jsonb_build_object('pedido_id', gen_random_uuid(), 'tipo', 'imediata',
                                                        'user_id', gen_random_uuid())),
         'fichas', jsonb_build_array(jsonb_build_object('pedido_id', gen_random_uuid(),
                                                        'client_id', gen_random_uuid()))));
  IF r -> 'puladas' -> 'contas' ->> 'nao_existe_neste_backup' IS DISTINCT FROM '1'
     OR r -> 'puladas' -> 'fichas' ->> 'nao_existe_neste_backup' IS DISTINCT FROM '1'
     OR jsonb_array_length(r -> 'falhas') <> 0 THEN
    RAISE EXCEPTION '8: o que não existe neste backup não foi contado (%)', r;
  END IF;
  -- ficha sem conta (ou cuja conta já não existe) e sem pedido no backup: apaga mesmo assim
  WITH c AS (INSERT INTO public.clients (shop_id, name, phone)
             SELECT id, 'Sem conta 3369', '61900003383' FROM public.shops ORDER BY created_at LIMIT 1
             RETURNING id)
  SELECT set_config('prova.sem_conta', c.id::text, true) INTO _ficha FROM c;
  r := private.brizu_reaplicar_apagamentos(jsonb_build_object('contas', '[]'::jsonb,
         -- um item estragado não derruba o resto
         'mensagens', jsonb_build_array(jsonb_build_object('shop_id', 'estragado', 'external_id', 'x')),
         'fichas', jsonb_build_array(jsonb_build_object('pedido_id', gen_random_uuid(),
                   'client_id', current_setting('prova.sem_conta'), 'user_id', NULL, 'prazo_em', now()))));
  IF jsonb_array_length(r -> 'falhas') <> 1 OR r -> 'falhas' -> 0 ->> 'external_id' IS DISTINCT FROM 'x'
     OR (SELECT origem FROM public.lgpd_pedidos_titular WHERE client_id = current_setting('prova.sem_conta')::uuid)
          IS DISTINCT FROM 'conta_excluida'
     OR (SELECT anonimizada_em FROM public.clients WHERE id = current_setting('prova.sem_conta')::uuid) IS NULL THEN
    RAISE EXCEPTION '8: item estragado ou ficha sem conta (%)', r;
  END IF;
  -- pedido da lista com o mesmo id de um pedido de OUTRA ficha: nenhuma das duas é apagada
  WITH a AS (INSERT INTO public.clients (shop_id, name, phone)
             SELECT id, 'Da lista 3369', '61900003381' FROM public.shops ORDER BY created_at LIMIT 1
             RETURNING id, shop_id),
       b AS (INSERT INTO public.clients (shop_id, name, phone)
             SELECT id, 'De outro pedido 3369', '61900003382' FROM public.shops ORDER BY created_at LIMIT 1
             RETURNING id, shop_id),
       p AS (INSERT INTO public.lgpd_pedidos_titular (id, shop_id, loja_nome, client_id, prazo_em, origem)
             SELECT '00000000-0000-4000-8000-000000033690', b.shop_id, 'Prova', b.id, now() + interval '15 days',
                    'conta_excluida'
               FROM b)
  SELECT set_config('prova.da_lista', a.id::text, true) INTO _ficha FROM a;
  r := private.brizu_reaplicar_apagamentos(jsonb_build_object('contas', '[]'::jsonb, 'mensagens', '[]'::jsonb,
         'fichas', jsonb_build_array(jsonb_build_object('pedido_id', '00000000-0000-4000-8000-000000033690',
                   'client_id', current_setting('prova.da_lista'), 'prazo_em', now()))));
  IF jsonb_array_length(r -> 'falhas') <> 1 OR r -> 'falhas' -> 0 ->> 'erro' IS DISTINCT FROM 'pedido_de_outra_ficha'
     OR (SELECT count(*) FROM public.clients WHERE name IN ('Da lista 3369', 'De outro pedido 3369')
                                              AND anonimizada_em IS NULL) <> 2 THEN
    RAISE EXCEPTION '8: pedido de outra ficha apagou ficha ou não acusou (%)', r;
  END IF;
  IF has_function_privilege('service_role', 'private.brizu_reaplicar_apagamentos(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '8: a reaplicação é só de quem restaura o banco';
  END IF;
END $$;

ROLLBACK;
