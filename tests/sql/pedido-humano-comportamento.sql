-- Regra única do pedido de atendente humano (migração 20261124001680), provada
-- EXECUTANDO o banco em vigor: a mensagem do cliente entra em whatsapp_messages e
-- o gatilho real detect_human_handoff marca a conversa; o gatilho novo
-- trg_wa_conv_pedido_humano aplica a regra.
--
--   1. pedido novo sem dono: entra na fila com horário novo;
--   2. pedido repetido com o pedido já pendente: mantém o horário original e
--      não cria outra notificação;
--   3. "atendente" numa conversa com humano ATIVO: mantém o dono e o
--      atendimento humano (a central avisa só o dono);
--   4. conversa assumida com a pausa da IA vencida: volta para a fila;
--   5. qualquer outro escritor (ex.: o webhook) que grave um horário novo num
--      pedido já pendente não muda o horário;
--   6. prova por papel: anon e authenticated não executam a função da regra.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_usuario uuid;
  v_conv uuid;
  v_antigo timestamptz := now() - interval '1 day';
  c record;
  v_notificacoes integer;
  v_t0 timestamptz;
  v_conv2 uuid;
BEGIN
  -- loja com dona: a dona é quem assume pela RPC real (assume_conversation)
  SELECT s.id, s.owner_id INTO v_loja, v_usuario
    FROM public.shops s JOIN auth.users u ON u.id = s.owner_id
   ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL OR v_usuario IS NULL THEN
    RAISE EXCEPTION 'banco local sem loja ou sem usuário para o teste';
  END IF;

  -- ── 1. pedido novo sem dono ───────────────────────────────────────────────
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, status,
    human_requested, human_requested_at, assigned_to, pipeline_status)
  VALUES (v_loja, '5561900001680', 'Teste 001680', 'open', false, v_antigo, NULL, 'bot_active')
  RETURNING id INTO v_conv;

  v_t0 := clock_timestamp();
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'quero falar com um atendente');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF NOT c.human_requested THEN
    RAISE EXCEPTION '1: a palavra-chave deveria marcar o pedido humano';
  END IF;
  IF c.human_requested_at < v_t0 THEN
    RAISE EXCEPTION '1: pedido novo deveria renovar o horário (era %, ficou %)', v_antigo, c.human_requested_at;
  END IF;
  IF c.assigned_to IS NOT NULL THEN
    RAISE EXCEPTION '1: pedido sem dono deveria ficar na fila';
  END IF;

  -- ── 2. repetido com o pedido já pendente ─────────────────────────────────
  -- preparação: a própria regra não deixa mudar o horário de um pedido pendente,
  -- então o gatilho é desligado só para preparar (a transação é desfeita)
  ALTER TABLE public.whatsapp_conversations DISABLE TRIGGER trg_wa_conv_pedido_humano;
  UPDATE public.whatsapp_conversations
     SET human_requested_at = now() - interval '5 minutes'
   WHERE id = v_conv;
  ALTER TABLE public.whatsapp_conversations ENABLE TRIGGER trg_wa_conv_pedido_humano;
  SELECT count(*) INTO v_notificacoes
    FROM public.platform_notifications pn
   WHERE pn.source_shop_id = v_loja AND pn.created_at >= now();
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'cadê o atendente?');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.human_requested_at IS DISTINCT FROM now() - interval '5 minutes' THEN
    RAISE EXCEPTION '2: pedido repetido não pode mudar o horário (ficou %)', c.human_requested_at;
  END IF;
  IF (SELECT count(*) FROM public.platform_notifications pn
       WHERE pn.source_shop_id = v_loja AND pn.created_at >= now()) <> v_notificacoes THEN
    RAISE EXCEPTION '2: pedido repetido não pode criar outra notificação';
  END IF;

  -- ── 5. outro escritor (webhook) grava horário novo em pedido pendente ────
  UPDATE public.whatsapp_conversations
     SET human_requested = true, human_requested_at = now() + interval '1 hour'
   WHERE id = v_conv;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.human_requested_at IS DISTINCT FROM now() - interval '5 minutes' THEN
    RAISE EXCEPTION '5: escrita direta não pode mudar o horário de pedido pendente (ficou %)', c.human_requested_at;
  END IF;

  -- ── 3. humano ATIVO: "atendente" no meio da conversa mantém o dono ───────
  -- assume pela RPC real, como a dona (o pedido do passo 2 ainda está pendente)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_usuario, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_usuario::text, true);
  PERFORM public.assume_conversation(v_conv);
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.human_requested OR c.assigned_to IS DISTINCT FROM v_usuario OR c.pipeline_status <> 'human_active' THEN
    RAISE EXCEPTION '3: controle: assume_conversation deveria dar o dono e zerar o pedido';
  END IF;
  v_t0 := clock_timestamp();
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'o atendente me falou que tinha horário amanhã');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF NOT c.human_requested OR c.human_requested_at < v_t0 THEN
    RAISE EXCEPTION '3: pedido novo com dono ativo deveria marcar e renovar o horário';
  END IF;
  IF c.assigned_to IS DISTINCT FROM v_usuario THEN
    RAISE EXCEPTION '3: atendimento humano ativo não pode perder o dono';
  END IF;
  IF c.pipeline_status IS DISTINCT FROM 'human_active' THEN
    RAISE EXCEPTION '3: atendimento humano ativo deveria continuar human_active (ficou %)', c.pipeline_status;
  END IF;

  -- ── 3c. "Ciente": o dono assume de novo a conversa que já é dele (RPC real)
  -- e o pedido é zerado, sem recusa e sem perder o dono
  PERFORM public.assume_conversation(v_conv);
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.human_requested OR c.assigned_to IS DISTINCT FROM v_usuario THEN
    RAISE EXCEPTION '3c: o dono dar ciência (assume de novo) deveria zerar o pedido e manter o dono';
  END IF;

  -- ── 3b. dono e human_active SEM pausa da IA: continua ativo ─────────────
  UPDATE public.whatsapp_conversations
     SET human_requested = false, assigned_to = v_usuario,
         pipeline_status = 'human_active', ai_paused_until = NULL
   WHERE id = v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'pode chamar o gerente?');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.assigned_to IS DISTINCT FROM v_usuario OR c.pipeline_status IS DISTINCT FROM 'human_active' THEN
    RAISE EXCEPTION '3b: sem pausa da IA o atendimento humano segue ativo e mantém o dono';
  END IF;
  -- ── 4. assumida, mas a pausa da IA venceu: volta para a fila ─────────────
  UPDATE public.whatsapp_conversations
     SET human_requested = false, human_requested_at = v_antigo, assigned_to = v_usuario,
         pipeline_status = 'human_active', ai_paused_until = now() - interval '1 minute'
   WHERE id = v_conv;
  v_t0 := clock_timestamp();
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'quero falar com um humano de novo');
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.assigned_to IS NOT NULL THEN
    RAISE EXCEPTION '4: com a pausa vencida, o pedido novo deveria voltar para a fila';
  END IF;
  IF c.pipeline_status = 'human_active' THEN
    RAISE EXCEPTION '4: fora do atendimento humano, não pode ficar human_active';
  END IF;
  IF c.human_requested_at < v_t0 THEN
    RAISE EXCEPTION '4: pedido novo deveria renovar o horário';
  END IF;

  -- controle: assumir zera o pedido; o próximo é NOVO de novo
  UPDATE public.whatsapp_conversations
     SET human_requested = false, assigned_to = NULL, pipeline_status = 'bot_active',
         ai_paused_until = NULL, human_requested_at = v_antigo
   WHERE id = v_conv;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.human_requested OR c.human_requested_at IS DISTINCT FROM v_antigo THEN
    RAISE EXCEPTION 'controle: zerar o pedido não pode ser alterado pela regra';
  END IF;

  -- ── 7. conversa criada já pedindo humano (INSERT) segue a mesma regra ────
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, human_requested,
    human_requested_at, assigned_to, pipeline_status, ai_paused_until)
  VALUES (v_loja, '5561900001681', 'open', true, v_antigo, v_usuario, 'bot_active', NULL)
  RETURNING id INTO v_conv2;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv2;
  IF c.assigned_to IS NOT NULL OR c.human_requested_at <= v_antigo
     OR c.pipeline_status IS DISTINCT FROM 'waiting_customer' THEN
    RAISE EXCEPTION '7: INSERT pedindo humano sem atendimento ativo vai para a fila (sem dono, waiting_customer, horário novo)';
  END IF;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, human_requested,
    assigned_to, pipeline_status, ai_paused_until)
  VALUES (v_loja, '5561900001682', 'open', true, v_usuario, 'human_active', now() + interval '1 hour')
  RETURNING id INTO v_conv2;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv2;
  IF c.assigned_to IS DISTINCT FROM v_usuario OR c.pipeline_status <> 'human_active' THEN
    RAISE EXCEPTION '7: INSERT com atendimento humano ativo mantém o dono';
  END IF;

  -- ── 8. um comando que ENCERRA o atendimento e pede humano: vai para a fila ─
  UPDATE public.whatsapp_conversations
     SET human_requested = false, assigned_to = v_usuario, pipeline_status = 'human_active',
         ai_paused_until = now() + interval '1 hour'
   WHERE id = v_conv;
  UPDATE public.whatsapp_conversations
     SET assigned_to = NULL, pipeline_status = 'bot_active', ai_paused_until = NULL,
         human_requested = true
   WHERE id = v_conv;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.assigned_to IS NOT NULL OR c.pipeline_status = 'human_active' THEN
    RAISE EXCEPTION '8: o gatilho não pode ressuscitar o dono que o próprio comando tirou';
  END IF;

  -- ── 8b. um comando que DÁ o dono e pede humano (pausa anterior vencida): respeitado
  UPDATE public.whatsapp_conversations
     SET human_requested = false, assigned_to = NULL, pipeline_status = 'bot_active',
         ai_paused_until = now() - interval '1 hour'
   WHERE id = v_conv;
  UPDATE public.whatsapp_conversations
     SET assigned_to = v_usuario, pipeline_status = 'human_active',
         ai_paused_until = now() + interval '2 hours', human_requested = true
   WHERE id = v_conv;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF c.assigned_to IS DISTINCT FROM v_usuario OR c.pipeline_status <> 'human_active' THEN
    RAISE EXCEPTION '8b: o gatilho não pode tirar o dono que o próprio comando deu';
  END IF;

  -- ── 9. o papel do webhook (service_role) escreve e o gatilho dispara ─────
  UPDATE public.whatsapp_conversations
     SET human_requested = false, assigned_to = NULL, pipeline_status = 'bot_active',
         ai_paused_until = NULL
   WHERE id = v_conv;
  SET LOCAL ROLE service_role;
  v_t0 := clock_timestamp();
  UPDATE public.whatsapp_conversations
     SET human_requested = true, human_requested_at = v_antigo,
         pipeline_status = 'waiting_customer'
   WHERE id = v_conv;
  RESET ROLE;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_conv;
  IF NOT c.human_requested OR c.human_requested_at < v_t0 THEN
    RAISE EXCEPTION '9: como service_role o gatilho deveria aplicar a regra (horário novo)';
  END IF;

  -- ── 6. prova por papel ────────────────────────────────────────────────────
  IF has_function_privilege('anon', 'public.brizu_pedido_humano_regra()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_pedido_humano_regra()', 'EXECUTE') THEN
    RAISE EXCEPTION '6: anon/authenticated não podem executar a função da regra';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.whatsapp_conversations'::regclass
       AND tgname = 'trg_wa_conv_pedido_humano' AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION '6: gatilho trg_wa_conv_pedido_humano ausente ou desligado';
  END IF;

  RAISE NOTICE 'pedido-humano-comportamento: OK';
END $$;

ROLLBACK;
