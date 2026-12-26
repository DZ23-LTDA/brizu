-- Prova da fila atômica de MÍDIA do atendimento (migração 20261124002410,
-- estratégia 2: o pedido mora no banco), chamando as funções como cada papel,
-- com dados criados nesta transação:
--   1. propriedades: SECURITY DEFINER com search_path fixo; abrir, enfileirar e
--      cancelar só para authenticated; a varredura e o agendador só para
--      service_role; anon e PUBLIC em nada; a tabela de pedidos só legível
--      (pela RLS) por authenticated;
--   2. abrir: a chave nasce no banco; abrir de novo devolve o MESMO pedido
--      (novo = false), mesmo com outro arquivo; sem a posse não abre;
--   3. enfileirar: mensagem 'queued' com a referência opaca (decodifica para
--      <loja>/<conversa>/<pedido>), um evento e um outbox de kind 'media' SEM
--      URL; o pedido vira 'enfileirado'; repetir devolve a mesma mensagem, até
--      depois de a posse mudar; sem o arquivo no bucket: P0002;
--   4. cancelar: 'aberto' vira 'cancelado' (e a fila recusa depois);
--      'enfileirado' responde enfileirado; depois de cancelado, abrir cria
--      OUTRO pedido;
--   5. RLS e posse do pedido: outra pessoa da MESMA loja não vê nem cancela nem
--      enfileira o pedido de A; quem é de OUTRA loja também não;
--   6. varredura: pedido aberto há mais de 24 h vira cancelado; o enfileirado e
--      o aberto recente ficam.
-- O roteiro roda como postgres e emula o usuário com SET ROLE + claims (como
-- tests/sql/whatsapp-atendimento-comportamento.sql).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
-- A corrida (duas sessões ao mesmo tempo) está em
-- tests/sql/whatsapp-fila-de-midia-concorrencia.sh.
BEGIN;

-- 1) propriedades e permissões
DO $$
DECLARE
  v record;
  v_fn text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('public.abrir_pedido_de_midia_whatsapp(uuid,text,text,text,text,boolean)', 'authenticated'),
    ('public.enqueue_whatsapp_media(uuid,text,text,text)', 'authenticated'),
    ('public.cancelar_pedido_de_midia_whatsapp(uuid,uuid)', 'authenticated'),
    ('public.brizu_expirar_pedidos_de_midia_whatsapp()', 'service_role'),
    ('public.brizu_agendar_expiracao_pedidos_de_midia()', 'service_role')
  ) AS t(fn, papel) LOOP
    v_fn := v.fn;
    IF to_regprocedure(v_fn) IS NULL THEN RAISE EXCEPTION 'função % não existe', v_fn; END IF;
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn)) THEN
      RAISE EXCEPTION '% tem de ser SECURITY DEFINER', v_fn;
    END IF;
    IF NOT has_function_privilege(v.papel, v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% precisa executar %', v.papel, v_fn;
    END IF;
    -- só o papel certo: as da tela não são do servidor, e vice-versa
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege(
            CASE v.papel WHEN 'authenticated' THEN 'service_role' ELSE 'authenticated' END,
            v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'papel errado executa %', v_fn;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.oid = to_regprocedure(v_fn) AND a.grantee = 0
    ) THEN
      RAISE EXCEPTION 'PUBLIC não pode executar %', v_fn;
    END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.whatsapp_media_pedidos'::regclass) THEN
    RAISE EXCEPTION 'a tabela de pedidos precisa de RLS';
  END IF;
  IF has_table_privilege('anon', 'public.whatsapp_media_pedidos', 'SELECT')
     OR has_table_privilege('authenticated', 'public.whatsapp_media_pedidos', 'INSERT')
     OR has_table_privilege('authenticated', 'public.whatsapp_media_pedidos', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.whatsapp_media_pedidos', 'DELETE') THEN
    RAISE EXCEPTION 'a tabela de pedidos só pode ser lida pela API (escrita só pelas funções)';
  END IF;
END $$;

-- cenário: uma loja com dona, dois atendentes (A e B), outra loja com um
-- atendente (C), a conversa assumida por A e a conversa da outra loja
DO $$
DECLARE v_loja uuid; v_outra uuid; v_conv uuid; v_conv_outra uuid;
BEGIN
  SELECT s.id INTO v_loja FROM public.shops s WHERE s.owner_id IS NOT NULL ORDER BY s.created_at LIMIT 1;
  SELECT s.id INTO v_outra FROM public.shops s
   WHERE s.owner_id IS NOT NULL AND s.id <> v_loja ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL OR v_outra IS NULL THEN
    RAISE EXCEPTION 'pré-condição: são precisas duas lojas com dona no banco local';
  END IF;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('c1000000-0000-4000-8000-00000000000a', 'midia-a@teste.invalid', now()),
    ('c1000000-0000-4000-8000-00000000000b', 'midia-b@teste.invalid', now()),
    ('c1000000-0000-4000-8000-00000000000c', 'midia-c@teste.invalid', now()),
    ('c1000000-0000-4000-8000-00000000000d', 'midia-estranho@teste.invalid', now());
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, 'c1000000-0000-4000-8000-00000000000a', 'reception'),
    (v_loja, 'c1000000-0000-4000-8000-00000000000b', 'reception'),
    (v_outra, 'c1000000-0000-4000-8000-00000000000c', 'reception');
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status, assigned_to)
  VALUES (v_loja, '5511900002360', 'open', 'human_active', 'c1000000-0000-4000-8000-00000000000a')
  RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status, assigned_to)
  VALUES (v_outra, '5511900002361', 'open', 'human_active', 'c1000000-0000-4000-8000-00000000000c')
  RETURNING id INTO v_conv_outra;
  PERFORM set_config('brizu_teste.loja', v_loja::text, true);
  PERFORM set_config('brizu_teste.conv', v_conv::text, true);
  PERFORM set_config('brizu_teste.conv_outra', v_conv_outra::text, true);
END $$;

-- 2) A abre: chave do banco; abrir de novo devolve o mesmo pedido
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r1 record; r2 record;
BEGIN
  SELECT * INTO STRICT r1 FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, ' contrato.pdf ', 'application/pdf', 'document', repeat('a', 64));
  IF NOT r1.novo OR r1.nome_do_arquivo <> 'contrato.pdf' THEN
    RAISE EXCEPTION 'primeiro abrir devia criar o pedido: %', row_to_json(r1);
  END IF;
  -- outro arquivo com um pedido aberto: volta o MESMO pedido (o da primeira vez)
  SELECT * INTO STRICT r2 FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'foto.png', 'image/png', 'image', repeat('a', 64));
  IF r2.novo OR r2.pedido_id <> r1.pedido_id OR r2.nome_do_arquivo <> 'contrato.pdf' THEN
    RAISE EXCEPTION 'abrir com um pedido aberto devia devolver o mesmo: %', row_to_json(r2);
  END IF;
  -- sem a impressão do arquivo (ou torta): recusado
  BEGIN
    PERFORM public.abrir_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv')::uuid, 'x.pdf', 'application/pdf', 'document', 'abc');
    RAISE EXCEPTION 'abriu pedido sem impressão válida';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- A vê o próprio pedido pela API (RLS)
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_media_pedidos WHERE id = r1.pedido_id AND estado = 'aberto') THEN
    RAISE EXCEPTION 'A devia ver o próprio pedido aberto';
  END IF;
  -- sem o arquivo no bucket: P0002 e nada enfileirado
  BEGIN
    PERFORM public.enqueue_whatsapp_media(r1.pedido_id, 'application/pdf', 'contrato.pdf', 'segue o contrato');
    RAISE EXCEPTION 'enfileirou sem o arquivo no bucket';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  PERFORM set_config('brizu_teste.pedido1', r1.pedido_id::text, true);
END $$;
RESET ROLE;

-- o arquivo do pedido 1 subiu
INSERT INTO storage.objects (bucket_id, name)
VALUES ('whatsapp-media', current_setting('brizu_teste.loja') || '/' || current_setting('brizu_teste.conv')
        || '/' || current_setting('brizu_teste.pedido1'));

-- 5) B (mesma loja, sem a posse) e C (outra loja): não veem, não enfileiram,
-- não cancelam o pedido de A
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000b', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_media_pedidos WHERE id = current_setting('brizu_teste.pedido1')::uuid) THEN
    RAISE EXCEPTION 'B (mesma loja) viu o pedido de A';
  END IF;
  BEGIN
    PERFORM public.enqueue_whatsapp_media(current_setting('brizu_teste.pedido1')::uuid, 'application/pdf', 'contrato.pdf', NULL);
    RAISE EXCEPTION 'B enfileirou o pedido de A';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.cancelar_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv')::uuid, current_setting('brizu_teste.pedido1')::uuid);
    RAISE EXCEPTION 'B cancelou o pedido de A';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- B não abre pedido numa conversa que não assumiu
  BEGIN
    PERFORM public.abrir_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv')::uuid, 'b.png', 'image/png', 'image', repeat('a', 64));
    RAISE EXCEPTION 'B abriu pedido numa conversa assumida por A';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000c', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_media_pedidos WHERE id = current_setting('brizu_teste.pedido1')::uuid) THEN
    RAISE EXCEPTION 'C (outra loja) viu o pedido de A';
  END IF;
  BEGIN
    PERFORM public.enqueue_whatsapp_media(current_setting('brizu_teste.pedido1')::uuid, 'application/pdf', 'contrato.pdf', NULL);
    RAISE EXCEPTION 'C enfileirou o pedido de A';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- C tenta cancelar pelo caminho da própria conversa: o pedido não é dela
  BEGIN
    PERFORM public.cancelar_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv_outra')::uuid, current_setting('brizu_teste.pedido1')::uuid);
    RAISE EXCEPTION 'C cancelou o pedido de A';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- C não abre pedido na conversa de outra loja
  BEGIN
    PERFORM public.abrir_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv')::uuid, 'c.png', 'image/png', 'image', repeat('a', 64));
    RAISE EXCEPTION 'C abriu pedido na conversa de outra loja';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000d', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'x.png', 'image/png', 'image', repeat('a', 64));
  RAISE EXCEPTION 'o estranho abriu pedido';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

-- 3) A enfileira; repete; o pedido vira enfileirado
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r1 record; r2 record; v_cancel text;
BEGIN
  SELECT * INTO STRICT r1 FROM public.enqueue_whatsapp_media(
    current_setting('brizu_teste.pedido1')::uuid, 'application/pdf', 'contrato.pdf', ' segue o contrato ');
  SELECT * INTO STRICT r2 FROM public.enqueue_whatsapp_media(
    current_setting('brizu_teste.pedido1')::uuid, 'application/pdf', 'contrato.pdf', ' segue o contrato ');
  IF r1.message_id <> current_setting('brizu_teste.pedido1')::uuid
     OR r1.message_id IS DISTINCT FROM r2.message_id OR r1.event_id IS DISTINCT FROM r2.event_id THEN
    RAISE EXCEPTION 'repetição devia devolver a mesma mensagem (id do pedido) e o mesmo evento';
  END IF;
  -- cancelar um pedido que já entrou: responde enfileirado (o arquivo fica)
  v_cancel := public.cancelar_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, current_setting('brizu_teste.pedido1')::uuid);
  IF v_cancel <> 'enfileirado' THEN RAISE EXCEPTION 'cancelar o enfileirado devia responder enfileirado, veio %', v_cancel; END IF;
END $$;
RESET ROLE;

DO $$
DECLARE m record; v_eventos int; v_outbox record; v_json jsonb; v_b64 text; v_estado text;
BEGIN
  SELECT * INTO STRICT m FROM public.whatsapp_messages WHERE id = current_setting('brizu_teste.pedido1')::uuid;
  IF m.status <> 'queued' OR m.direction <> 'outbound' OR m.media_type <> 'document'
     OR m.body IS DISTINCT FROM 'segue o contrato'
     OR m.sent_by IS DISTINCT FROM 'c1000000-0000-4000-8000-00000000000a'::uuid THEN
    RAISE EXCEPTION 'mensagem gravada errada: %', row_to_json(m);
  END IF;
  -- a referência opaca decodifica para o caminho do pedido (e não é URL)
  IF m.media_url NOT LIKE 'dz23-media:v1:%' OR m.media_url LIKE '%http%' THEN
    RAISE EXCEPTION 'media_url devia ser a referência opaca, veio %', m.media_url;
  END IF;
  v_b64 := translate(substr(m.media_url, length('dz23-media:v1:') + 1), '-_', '+/');
  v_b64 := v_b64 || repeat('=', (4 - length(v_b64) % 4) % 4);
  v_json := convert_from(decode(v_b64, 'base64'), 'UTF8')::jsonb;
  IF v_json <> jsonb_build_object('version', 1, 'bucket', 'whatsapp-media',
       'shopId', current_setting('brizu_teste.loja'),
       'path', current_setting('brizu_teste.loja') || '/' || current_setting('brizu_teste.conv')
               || '/' || current_setting('brizu_teste.pedido1')) THEN
    RAISE EXCEPTION 'referência decodificada errada: %', v_json;
  END IF;
  SELECT count(*) INTO v_eventos FROM public.domain_events
   WHERE aggregate_id = current_setting('brizu_teste.pedido1')::uuid;
  IF v_eventos <> 1 THEN RAISE EXCEPTION 'devia haver um evento, há %', v_eventos; END IF;
  SELECT * INTO STRICT v_outbox FROM public.outbox_events
   WHERE aggregate_id = current_setting('brizu_teste.pedido1')::uuid;
  IF v_outbox.channel <> 'whatsapp' OR v_outbox.status <> 'PENDING'
     OR v_outbox.payload->>'kind' <> 'media' OR v_outbox.payload->>'media_type' <> 'document'
     OR v_outbox.payload->>'file_name' <> 'contrato.pdf'
     OR v_outbox.payload->>'mime_type' <> 'application/pdf'
     OR v_outbox.payload->>'caption' <> 'segue o contrato' THEN
    RAISE EXCEPTION 'outbox errado: %', v_outbox.payload;
  END IF;
  -- nenhuma URL no evento: o worker assina na hora do envio
  IF v_outbox.payload::text LIKE '%http%' OR v_outbox.payload::text LIKE '%dz23-media%' THEN
    RAISE EXCEPTION 'o evento não pode carregar URL nem referência: %', v_outbox.payload;
  END IF;
  SELECT estado INTO v_estado FROM public.whatsapp_media_pedidos WHERE id = current_setting('brizu_teste.pedido1')::uuid;
  IF v_estado <> 'enfileirado' THEN RAISE EXCEPTION 'o pedido devia estar enfileirado, está %', v_estado; END IF;
END $$;

-- 3b) o servidor confere o arquivo do evento com o pedido gravado (20261124003353): lê as colunas da comparação, que
-- batem com o evento legítimo, e mais nenhuma; anon não lê nem estas
SET LOCAL ROLE service_role;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_media_pedidos p
      JOIN public.outbox_events o ON o.aggregate_id = p.id AND o.tenant_id = p.shop_id
     WHERE p.id = current_setting('brizu_teste.pedido1')::uuid
       AND p.conversation_id = (o.payload->>'conversation_id')::uuid
       AND p.file_name = o.payload->>'file_name' AND p.mime_type = o.payload->>'mime_type') THEN
    RAISE EXCEPTION 'o arquivo do evento legítimo não bate com o pedido: a mídia não sairia';
  END IF;
  BEGIN
    PERFORM p.sha256_original FROM public.whatsapp_media_pedidos p;
    RAISE EXCEPTION 'o servidor lê mais do que a comparação usa';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF has_any_column_privilege('anon', 'public.whatsapp_media_pedidos', 'SELECT') THEN
    RAISE EXCEPTION 'anon lê coluna do pedido de mídia';
  END IF;
END $$;

-- 4a) regra sem relógio: o mesmo arquivo (mesmo SHA-256), da mesma pessoa, na
-- mesma conversa, nunca vira outro pedido sem o clique "Enviar de novo", em
-- qualquer tempo. O pedido 1 foi aberto há 30 dias e acabou de entrar na fila
-- (o caso da janela antiga): a abertura atrasada recebe ELE.
UPDATE public.whatsapp_media_pedidos
   SET created_at = now() - interval '30 days'
 WHERE id = current_setting('brizu_teste.pedido1')::uuid;
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r record; v text; v_reenvio int;
BEGIN
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64));
  IF r.novo OR r.pedido_id <> current_setting('brizu_teste.pedido1')::uuid OR r.pedido_estado <> 'enfileirado' THEN
    RAISE EXCEPTION 'abertura atrasada do mesmo arquivo devia devolver o pedido da fila: %', row_to_json(r);
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_media_pedidos
       WHERE conversation_id = current_setting('brizu_teste.conv')::uuid) <> 1 THEN
    RAISE EXCEPTION 'a abertura atrasada criou outro pedido';
  END IF;

  -- "Enviar de novo": o reenvio seguinte (1), outro pedido
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64), true);
  IF NOT r.novo OR r.pedido_id = current_setting('brizu_teste.pedido1')::uuid THEN
    RAISE EXCEPTION 'mandar de novo de propósito devia criar outro pedido: %', row_to_json(r);
  END IF;
  SELECT p.reenvio INTO v_reenvio FROM public.whatsapp_media_pedidos p WHERE p.id = r.pedido_id;
  IF v_reenvio <> 1 THEN RAISE EXCEPTION 'o primeiro reenvio devia ser 1, veio %', v_reenvio; END IF;
  PERFORM set_config('brizu_teste.reenvio1', r.pedido_id::text, true);

  -- abrir o mesmo arquivo de novo, sem o clique: é o reenvio aberto, não um terceiro
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64));
  IF r.novo OR r.pedido_id <> current_setting('brizu_teste.reenvio1')::uuid THEN
    RAISE EXCEPTION 'abrir de novo devia devolver o reenvio aberto: %', row_to_json(r);
  END IF;

  -- desiste do reenvio: o cancelado libera só o número dele
  v := public.cancelar_pedido_de_midia_whatsapp(current_setting('brizu_teste.conv')::uuid,
    current_setting('brizu_teste.reenvio1')::uuid);
  IF v <> 'cancelado' THEN RAISE EXCEPTION 'cancelar o reenvio devia responder cancelado, veio %', v; END IF;
  -- sem o clique, o mesmo arquivo continua sendo o pedido 1 (enfileirado)
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64));
  IF r.novo OR r.pedido_id <> current_setting('brizu_teste.pedido1')::uuid THEN
    RAISE EXCEPTION 'depois do reenvio cancelado, o mesmo arquivo devia voltar ao pedido 1: %', row_to_json(r);
  END IF;
  -- com o clique, o reenvio 1 de novo (o cancelado não conta)
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64), true);
  SELECT p.reenvio INTO v_reenvio FROM public.whatsapp_media_pedidos p WHERE p.id = r.pedido_id;
  IF NOT r.novo OR v_reenvio <> 1 THEN
    RAISE EXCEPTION 'o reenvio depois do cancelado devia ser 1 e novo: % (reenvio %)', row_to_json(r), v_reenvio;
  END IF;
  -- desiste deste também (o resto do roteiro segue sem pedido aberto)
  v := public.cancelar_pedido_de_midia_whatsapp(current_setting('brizu_teste.conv')::uuid, r.pedido_id);
  IF v <> 'cancelado' THEN RAISE EXCEPTION 'cancelar o segundo reenvio devia responder cancelado, veio %', v; END IF;
END $$;
RESET ROLE;

-- 4) depois de enfileirado, abrir (outro arquivo) cria OUTRO pedido; cancelado, a fila recusa
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r record; v text;
BEGIN
  SELECT * INTO STRICT r FROM public.abrir_pedido_de_midia_whatsapp(
    current_setting('brizu_teste.conv')::uuid, 'foto.png', 'image/png', 'image', repeat('e', 64));
  IF NOT r.novo OR r.pedido_id = current_setting('brizu_teste.pedido1')::uuid THEN
    RAISE EXCEPTION 'depois de enfileirado, abrir devia criar outro pedido: %', row_to_json(r);
  END IF;
  -- o arquivo final tem de ser da família do pedido (imagem aqui)
  BEGIN
    PERFORM public.enqueue_whatsapp_media(r.pedido_id, 'application/pdf', 'contrato.pdf', NULL);
    RAISE EXCEPTION 'enfileirou um documento num pedido de imagem';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  v := public.cancelar_pedido_de_midia_whatsapp(current_setting('brizu_teste.conv')::uuid, r.pedido_id);
  IF v <> 'cancelado' THEN RAISE EXCEPTION 'cancelar o aberto devia responder cancelado, veio %', v; END IF;
  -- de novo: continua cancelado
  v := public.cancelar_pedido_de_midia_whatsapp(current_setting('brizu_teste.conv')::uuid, r.pedido_id);
  IF v <> 'cancelado' THEN RAISE EXCEPTION 'cancelar de novo devia continuar cancelado, veio %', v; END IF;
  BEGIN
    PERFORM public.enqueue_whatsapp_media(r.pedido_id, 'application/pdf', 'contrato.pdf', NULL);
    RAISE EXCEPTION 'enfileirou um pedido cancelado';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  PERFORM set_config('brizu_teste.pedido2', r.pedido_id::text, true);
END $$;
RESET ROLE;

-- posse perdida: a conversa volta para a Sofia (o assigned_to antigo fica)
UPDATE public.whatsapp_conversations SET pipeline_status = 'bot_active'
 WHERE id = current_setting('brizu_teste.conv')::uuid;
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r record;
BEGIN
  -- sem a posse, A não abre pedido novo
  BEGIN
    PERFORM public.abrir_pedido_de_midia_whatsapp(
      current_setting('brizu_teste.conv')::uuid, 'sem-posse.png', 'image/png', 'image', repeat('f', 64));
    RAISE EXCEPTION 'abriu pedido sem a posse';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- mas a repetição do pedido que já entrou continua confirmada
  SELECT * INTO STRICT r FROM public.enqueue_whatsapp_media(
    current_setting('brizu_teste.pedido1')::uuid, 'application/pdf', 'contrato.pdf', 'segue o contrato');
  IF r.message_id <> current_setting('brizu_teste.pedido1')::uuid THEN
    RAISE EXCEPTION 'repetição depois da troca de posse devia devolver a mensagem da fila';
  END IF;
END $$;
RESET ROLE;

-- 6) varredura: aberto há mais de 24 h vira cancelado; o recente e o
-- enfileirado ficam
UPDATE public.whatsapp_conversations SET pipeline_status = 'human_active'
 WHERE id = current_setting('brizu_teste.conv')::uuid;
INSERT INTO public.whatsapp_media_pedidos (id, shop_id, conversation_id, criado_por, file_name, mime_type, media_type, sha256_original, created_at)
VALUES
  ('d1000000-0000-4000-8000-0000000000e1',
   (SELECT c.shop_id FROM public.whatsapp_conversations c WHERE c.id = current_setting('brizu_teste.conv_outra')::uuid),
   current_setting('brizu_teste.conv_outra')::uuid, 'c1000000-0000-4000-8000-00000000000c',
   'velho.png', 'image/png', 'image', repeat('b', 64), now() - interval '25 hours'),
  ('d1000000-0000-4000-8000-0000000000e2', current_setting('brizu_teste.loja')::uuid,
   current_setting('brizu_teste.conv')::uuid, 'c1000000-0000-4000-8000-00000000000b',
   'recente.png', 'image/png', 'image', repeat('c', 64), now() - interval '1 hour');
SET LOCAL ROLE service_role;
SELECT set_config('brizu_teste.expirados', public.brizu_expirar_pedidos_de_midia_whatsapp()::text, true);
RESET ROLE;
DO $$
BEGIN
  IF current_setting('brizu_teste.expirados')::int < 1 THEN
    RAISE EXCEPTION 'a varredura não cancelou o pedido velho';
  END IF;
  IF (SELECT estado FROM public.whatsapp_media_pedidos WHERE id = 'd1000000-0000-4000-8000-0000000000e1') <> 'cancelado' THEN
    RAISE EXCEPTION 'pedido aberto há 25 h devia ficar cancelado';
  END IF;
  IF (SELECT estado FROM public.whatsapp_media_pedidos WHERE id = 'd1000000-0000-4000-8000-0000000000e2') <> 'aberto' THEN
    RAISE EXCEPTION 'pedido aberto há 1 h não podia ser cancelado';
  END IF;
  IF (SELECT estado FROM public.whatsapp_media_pedidos WHERE id = current_setting('brizu_teste.pedido1')::uuid) <> 'enfileirado' THEN
    RAISE EXCEPTION 'a varredura não pode mexer no enfileirado';
  END IF;
END $$;

-- o índice garante um aberto por (conversa, pessoa) mesmo fora das funções
DO $$
BEGIN
  INSERT INTO public.whatsapp_media_pedidos (shop_id, conversation_id, criado_por, file_name, mime_type, media_type, sha256_original)
  VALUES (current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.conv')::uuid,
          'c1000000-0000-4000-8000-00000000000b', 'segundo.png', 'image/png', 'image', repeat('a', 64));
  RAISE EXCEPTION 'o índice deixou dois pedidos abertos da mesma pessoa na mesma conversa';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- e um envio por (conversa, pessoa, arquivo, reenvio) fora os cancelados,
-- mesmo fora das funções e em qualquer estado
DO $$
BEGIN
  INSERT INTO public.whatsapp_media_pedidos (shop_id, conversation_id, criado_por, file_name, mime_type, media_type, sha256_original, estado)
  VALUES (current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.conv')::uuid,
          'c1000000-0000-4000-8000-00000000000a', 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64), 'enfileirado');
  RAISE EXCEPTION 'o índice deixou duas linhas vivas do mesmo envio';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- quem sai da equipe da loja deixa de ver o próprio pedido (a RLS pede as duas
-- coisas: ser quem abriu E ser da equipe da loja)
DELETE FROM public.shop_members
 WHERE shop_id = current_setting('brizu_teste.loja')::uuid
   AND user_id = 'c1000000-0000-4000-8000-00000000000a';
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c1000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_media_pedidos WHERE id = current_setting('brizu_teste.pedido1')::uuid) THEN
    RAISE EXCEPTION 'quem saiu da equipe ainda vê o pedido da loja';
  END IF;
END $$;
RESET ROLE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE id = current_setting('brizu_teste.pedido2')::uuid)
     OR EXISTS (SELECT 1 FROM public.outbox_events WHERE aggregate_id = current_setting('brizu_teste.pedido2')::uuid) THEN
    RAISE EXCEPTION 'pedido cancelado deixou mensagem ou outbox';
  END IF;
END $$;

SELECT 'OK whatsapp-fila-de-midia' AS resultado;
ROLLBACK;
