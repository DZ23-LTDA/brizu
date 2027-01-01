-- R50: idade máxima permanente da fila da Sofia e limpeza diária das tabelas dela.
--
-- 1. Idade máxima. A expiração da 20261124002850 valia uma vez só, na ativação.
--    Agora claim_sofia_dispatch_outbox marca 'dead' (SOFIA_EXPIRADA_POR_IDADE)
--    toda resposta pendente, em nova tentativa ou com a vez vencida que foi
--    RECEBIDA (created_at) há mais de 15 minutos, antes de pegar o lote. A conta
--    é a partir do recebimento, não da primeira tentativa: a Sofia responder 40
--    minutos depois é pior que não responder. Se as tentativas (30 s, 1 min,
--    2 min, 4 min, 8 min...) passam de 15 minutos, quem para é a tentativa; o
--    prazo não sobe. A mensagem do cliente fica em whatsapp_messages e continua
--    no Atendimento para a equipe responder à mão. O claim só garante a idade
--    na hora de pegar; o envio pode sair minutos depois (modelo, agenda). Por
--    isso o worker chama public.brizu_sofia_resposta_no_prazo logo antes de
--    reservar e de cada envio ao WhatsApp: passou dos 15 minutos, a resposta
--    morre por idade ali e não sai, mesmo com a vez ainda válida.
--    Exceção: a confirmação de uma ação na agenda já feita no prazo (reservar,
--    remarcar, cancelar). Sem ela o cliente não sabe que o horário existe e
--    pode marcar de novo, ligar ou faltar. A linha guarda acao_feita_em e o
--    texto da confirmação (payload->'confirmacao_pendente'); a idade não a
--    mata: a nova tentativa só reenvia esse texto, no modo 'confirmar', sem
--    rodar o modelo nem agir de novo, com teto próprio de 5 tentativas a
--    partir da ação (max_attempts sobe para attempts + 5) e teto absoluto de
--    1 hora depois da ação. Se a linha morre
--    assim mesmo (teto, loja desligada, equipe assumiu), a conversa vai para a
--    fila da equipe com o aviso "confirmação não enviada".
--
-- 2. Limpeza diária (pg_cron, só SQL, sem segredo nem HTTP), às 03:30 UTC:
--    private.brizu_limpar_sofia() lê private.brizu_retencao_sofia (item, ligado,
--    dias) e só roda o que está ligado.
--    Ligados:
--    - fila_payload (7 dias da chegada): o payload da resposta entregue ou
--      morta vira {}; a pendente velha da fila parada morre por idade antes.
--      A linha fica: persist_whatsapp_message_with_sofia_outbox enfileira com
--      ON CONFLICT (shop_id, idempotency_key); sem a linha, uma reentrega tardia
--      da Evolution faria a Sofia responder de novo. Ela sai com a mensagem
--      (FK em CASCADE).
--    - confirmacoes (30 dias): prévias de envio e de ação usadas ou vencidas.
--    Desligados, à espera do prazo da dona (a Política de Privacidade publicada
--    não promete prazo: "pelo tempo necessário", politica.tsx seção 6):
--    - as 10 cleanup_sofia_* do schema inicial, com os prazos que já têm;
--    - threads_equipe (365 dias sem mensagem nova) e sofia_actions (365 dias
--      depois de terminada).
--    Ligar um item é um UPDATE nesta tabela, numa migração, com a decisão da dona.
--
-- 3. public.brizu_saude_da_fila_da_sofia(): o estado REAL para a página de saúde
--    da Sofia (rotina agendada, última execução, itens, quantas respostas
--    expiraram por idade nas últimas 24 h e quantas estão paradas na fila).
--    Antes a página afirmava uma limpeza diária que não existia.
--
-- Rollback: docs/deploy/rollback/20261124002960-desfaz-idade-e-limpeza-da-sofia.sql

BEGIN;

-- ---------------------------------------------------------------------------
-- Prazos da limpeza: um item por linha. Privada: só as funções desta migração.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.brizu_retencao_sofia (
  item text PRIMARY KEY CHECK (item IN (
    'fila_payload', 'confirmacoes',
    'action_recommendations', 'audit_log', 'customer_profiles', 'manager_snapshots',
    'opportunities', 'quality_events', 'relationship_health', 'relationship_hint_events',
    'return_drift_snapshots', 'return_predictions',
    'threads_equipe', 'sofia_actions')),
  ligado boolean NOT NULL,
  dias integer NOT NULL CHECK (dias BETWEEN 1 AND 3650),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  -- cleanup_sofia_customer_profiles() não recebe prazo: o dela é fixo em 365
  CHECK (item <> 'customer_profiles' OR dias = 365)
);
REVOKE ALL ON TABLE private.brizu_retencao_sofia FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE private.brizu_retencao_sofia IS
  'R50: prazos da limpeza diária da Sofia (private.brizu_limpar_sofia). ligado = false fica de fora. Ligar um item exige decisão da dona e uma migração.';

INSERT INTO private.brizu_retencao_sofia (item, ligado, dias) VALUES
  ('fila_payload', true, 7),
  ('confirmacoes', true, 30),
  ('action_recommendations', false, 365),
  ('audit_log', false, 90),
  ('customer_profiles', false, 365),
  ('manager_snapshots', false, 365),
  ('opportunities', false, 180),
  ('quality_events', false, 90),
  ('relationship_health', false, 365),
  ('relationship_hint_events', false, 180),
  ('return_drift_snapshots', false, 365),
  ('return_predictions', false, 365),
  ('threads_equipe', false, 365),
  ('sofia_actions', false, 365)
ON CONFLICT (item) DO NOTHING;
-- uma tabela que já existia incompleta (CREATE TABLE IF NOT EXISTS e ON
-- CONFLICT DO NOTHING não a corrigem) faria a limpeza pular itens calada
DO $prazos$
BEGIN
  IF (SELECT count(*) FROM private.brizu_retencao_sofia) <> 14
     OR NOT EXISTS (SELECT 1 FROM private.brizu_retencao_sofia WHERE item = 'fila_payload' AND ligado)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_retencao_sofia WHERE item = 'confirmacoes' AND ligado) THEN
    RAISE EXCEPTION 'R50: private.brizu_retencao_sofia incompleta (precisa dos 14 itens, com fila_payload e confirmacoes ligados)';
  END IF;
END $prazos$;

-- Índices: no deploy, o passo 2.4 do roteiro já os cria com CONCURRENTLY
-- (docs/deploy/pre-voo-indices-20261124002960-concurrently.sql); aqui o IF NOT
-- EXISTS não constrói nada. Num banco sem o passo (CI, local), a construção
-- trava escrita na tabela só pelo tempo dela; numa tabela grande sem o passo,
-- a migração recusa (a trava poderia durar minutos e as respostas represadas
-- passariam do prazo de 15 min).
DO $passo24$
BEGIN
  -- tamanho físico (exato, sem depender de ANALYZE: reltuples é -1 numa
  -- tabela nunca analisada, como depois de um restore) ou a estimativa
  IF (pg_relation_size('public.sofia_dispatch_outbox') > 64 * 1024 * 1024
      OR (SELECT c.reltuples FROM pg_class c WHERE c.oid = 'public.sofia_dispatch_outbox'::regclass) > 100000)
     AND EXISTS (
       SELECT 1
         FROM unnest(ARRAY['sofia_dispatch_outbox_expirada_por_idade_idx',
                           'sofia_dispatch_outbox_em_processamento_idx',
                           'sofia_dispatch_outbox_payload_a_zerar_idx']) AS n(nome)
        WHERE to_regclass('public.' || n.nome) IS NULL) THEN
    RAISE EXCEPTION 'R50: sofia_dispatch_outbox é grande (mais de 64 MB ou de 100000 linhas) e faltam índices da fila: rode antes o passo 2.4 do roteiro (CREATE INDEX CONCURRENTLY)';
  END IF;
  -- a tabela de logs das integrações também cresce sem limite: o índice da
  -- contagem das mensagens enviadas sem registro segue a mesma regra
  IF (pg_relation_size('public.integration_logs') > 64 * 1024 * 1024
      OR (SELECT c.reltuples FROM pg_class c WHERE c.oid = 'public.integration_logs'::regclass) > 100000)
     AND to_regclass('public.integration_logs_sofia_sem_registro_idx') IS NULL THEN
    RAISE EXCEPTION 'R50: integration_logs é grande (mais de 64 MB ou de 100000 linhas) e falta o índice da saúde da Sofia: rode antes o passo 2.4 do roteiro (CREATE INDEX CONCURRENTLY)';
  END IF;
END $passo24$;
-- a contagem da página de saúde (expiradas por idade nas últimas 24 h)
CREATE INDEX IF NOT EXISTS sofia_dispatch_outbox_expirada_por_idade_idx
  ON public.sofia_dispatch_outbox (updated_at)
  WHERE last_error = 'SOFIA_EXPIRADA_POR_IDADE';
-- a vez em processamento: o claim procura a vencida a cada minuto, e a tabela
-- guarda o histórico (a linha só sai com a mensagem); sem isto, cada claim
-- varreria a tabela inteira. Os pendentes já têm sofia_dispatch_outbox_due_idx.
CREATE INDEX IF NOT EXISTS sofia_dispatch_outbox_em_processamento_idx
  ON public.sofia_dispatch_outbox (locked_at)
  WHERE status = 'processing';
-- a limpeza zera o payload pela data de recebimento
CREATE INDEX IF NOT EXISTS sofia_dispatch_outbox_payload_a_zerar_idx
  ON public.sofia_dispatch_outbox (created_at)
  WHERE status IN ('succeeded', 'dead') AND payload <> '{}'::jsonb;
-- a página de saúde conta as mensagens da Sofia enviadas sem registro nas
-- últimas 24 h (evento raro): o índice parcial só tem essas linhas
CREATE INDEX IF NOT EXISTS integration_logs_sofia_sem_registro_idx
  ON public.integration_logs (created_at)
  WHERE provider = 'sofia' AND event = 'mensagem_enviada_sem_registro';

-- Um índice INVÁLIDO (CONCURRENTLY que falhou no meio) faria o IF NOT EXISTS
-- pular calado e a fila varreria a tabela inteira: falha fechada.
DO $valida$
DECLARE v_ruins text;
BEGIN
  SELECT string_agg(n.nome, ', ' ORDER BY n.nome) INTO v_ruins
    FROM unnest(ARRAY['sofia_dispatch_outbox_expirada_por_idade_idx',
                      'sofia_dispatch_outbox_em_processamento_idx',
                      'sofia_dispatch_outbox_payload_a_zerar_idx',
                      'integration_logs_sofia_sem_registro_idx']) AS n(nome)
   WHERE NOT EXISTS (SELECT 1 FROM pg_index i
                       JOIN pg_class c ON c.oid = i.indexrelid
                      WHERE c.relname = n.nome AND c.relnamespace = 'public'::regnamespace
                        AND i.indisvalid);
  IF v_ruins IS NOT NULL THEN
    RAISE EXCEPTION 'R50: índice da fila da Sofia faltando ou inválido: %. DROP INDEX CONCURRENTLY dele e rode de novo o passo 2.4 do roteiro', v_ruins;
  END IF;
END $valida$;

-- ---------------------------------------------------------------------------
-- A ação na agenda já feita e o aviso para a equipe (colunas novas, nulas: só
-- catálogo, sem reescrever a tabela)
-- ---------------------------------------------------------------------------
ALTER TABLE public.sofia_dispatch_outbox
  ADD COLUMN IF NOT EXISTS acao_feita_em timestamptz;
COMMENT ON COLUMN public.sofia_dispatch_outbox.acao_feita_em IS
  'R50: quando a Sofia fez a ação na agenda (reservar, remarcar, cancelar) desta mensagem. Preenchida, a linha não morre por idade: a nova tentativa só reenvia a confirmação guardada em payload->confirmacao_pendente.';
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS aviso_para_equipe text,
  ADD COLUMN IF NOT EXISTS aviso_para_equipe_em timestamptz;
COMMENT ON COLUMN public.whatsapp_conversations.aviso_para_equipe IS
  'R50: o que a equipe precisa fazer nesta conversa (ex.: confirmação da Sofia não enviada). Vale enquanto o pedido de atendente que o trouxe estiver aberto (aviso_para_equipe_em >= human_requested_at).';

-- A mesma regra de idade do claim, num lugar só: o claim (a cada minuto) e a
-- limpeza diária (que pega a fila parada, quando nenhum claim roda) chamam esta.
-- Duas instruções, cada uma pelo seu índice parcial.
CREATE OR REPLACE FUNCTION private.brizu_expirar_fila_da_sofia_por_idade()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_n integer;
  v_m integer;
  v_k integer;
BEGIN
  -- Roda a cada claim. Usa o sofia_dispatch_outbox_due_idx, parcial na fila
  -- viva (pending/retry/processing), que esta própria regra limita a uns 15
  -- min de tráfego; medido (EXPLAIN ANALYZE): 0,1 ms em regime com 300 na
  -- fila viva e 145000 encerradas fora do índice (Index Scan no due_idx);
  -- matar 5000 de uma fila parada, menos de 1 s. No máximo 5000 de cada tipo por chamada: na
  -- retomada de uma fila parada há dias, o claim não vira uma transação longa
  -- (o resto morre nos claims seguintes, um por minuto; o claim já não pega
  -- nada recebido há mais de 15 min) e a limpeza diária repete até esvaziar.
  -- SKIP LOCKED: dois claims ao mesmo tempo não disputam (nem travam em
  -- deadlock) as mesmas linhas; a que um pular, o outro mata. A forma
  -- "id = ANY (ARRAY(seleção))" roda a seleção uma vez (InitPlan) e atualiza
  -- pela pkey em qualquer estatística; "id IN (subconsulta FOR UPDATE)" ou a
  -- junção com uma CTE podiam virar laço aninhado sobre a tabela inteira.
  -- Reserva já feita por esta mensagem (marcador de sofia_reservar_por_mensagem)
  -- sem a ação registrada na fila (o worker caiu entre a reserva e o registro):
  -- não é resposta velha, é confirmação perdida. A linha morre como
  -- confirmação não enviada, com acao_feita_em, e o gatilho chama a equipe.
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                           THEN 'SOFIA_CONFIRMACAO_NAO_ENVIADA' ELSE 'SOFIA_EXPIRADA_POR_IDADE' END,
         acao_feita_em = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                              THEN now() END,
         updated_at = now()
   WHERE o.id = ANY (ARRAY(
     SELECT x.id FROM public.sofia_dispatch_outbox x
      WHERE x.status IN ('pending', 'retry')
        AND x.created_at < now() - interval '15 minutes'
        -- só falta confirmar uma ação feita: a idade não mata (teto próprio)
        AND x.acao_feita_em IS NULL
      LIMIT 5000
      FOR UPDATE SKIP LOCKED));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                           THEN 'SOFIA_CONFIRMACAO_NAO_ENVIADA' ELSE 'SOFIA_EXPIRADA_POR_IDADE' END,
         acao_feita_em = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                              THEN now() END,
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = ANY (ARRAY(
     SELECT x.id FROM public.sofia_dispatch_outbox x
      WHERE x.status = 'processing'
        AND x.locked_at < now() - interval '5 minutes'
        AND x.created_at < now() - interval '15 minutes'
        AND x.acao_feita_em IS NULL
      LIMIT 5000
      FOR UPDATE SKIP LOCKED));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  -- A confirmação de uma ação feita tem teto de tentativas (5, pelo
  -- max_attempts) e também um teto absoluto: 1 hora depois da ação, a
  -- confirmação não sai mais (o horário pode já ter passado); a linha morre
  -- como confirmação não enviada e o gatilho leva a conversa à equipe.
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = 'SOFIA_CONFIRMACAO_NAO_ENVIADA',
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = ANY (ARRAY(
     SELECT x.id FROM public.sofia_dispatch_outbox x
      WHERE x.acao_feita_em < now() - interval '1 hour'
        AND (x.status IN ('pending', 'retry')
             OR (x.status = 'processing' AND x.locked_at < now() - interval '5 minutes'))
      LIMIT 5000
      FOR UPDATE SKIP LOCKED));
  GET DIAGNOSTICS v_k = ROW_COUNT;
  RETURN v_n + v_m + v_k;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_expirar_fila_da_sofia_por_idade()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. Idade máxima permanente no claim
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_sofia_dispatch_outbox(p_batch_size integer DEFAULT 20)
RETURNS SETOF public.sofia_dispatch_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  -- R50: recebida há mais de 15 minutos não sai mais (nem em nova tentativa,
  -- nem com a vez de outro trabalhador vencida). Primeiro, para o motivo ser a
  -- idade mesmo quando as tentativas também acabaram.
  PERFORM private.brizu_expirar_fila_da_sofia_por_idade();

  UPDATE public.sofia_dispatch_outbox
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = coalesce(last_error, 'worker lease expired after maximum attempts'),
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE status = 'processing'
     AND locked_at < now() - interval '5 minutes'
     AND attempts >= max_attempts;

  -- Terminalize policy skips before claiming.  This keeps disabled, paused and
  -- human-owned conversations away from every worker, including older workers
  -- that only know how to call the claim RPC.
  WITH ineligible AS (
    SELECT
      o.id,
      CASE
        WHEN coalesce(s.ai_auto_reply_enabled, false) IS NOT TRUE
          THEN 'SOFIA_SKIPPED_SHOP_DISABLED'
        WHEN s.ai_paused_until IS NOT NULL AND s.ai_paused_until > now()
          THEN 'SOFIA_SKIPPED_SHOP_PAUSED'
        WHEN c.status NOT IN ('open', 'pending')
          THEN 'SOFIA_SKIPPED_CONVERSATION_CLOSED'
        WHEN coalesce(c.human_requested, false) IS TRUE
          THEN 'SOFIA_SKIPPED_HUMAN_REQUESTED'
        WHEN c.assigned_to IS NOT NULL
          THEN 'SOFIA_SKIPPED_HUMAN_ASSIGNED'
        WHEN c.pipeline_status IS DISTINCT FROM 'bot_active'
          THEN 'SOFIA_SKIPPED_HANDOFF_PIPELINE'
        WHEN c.ai_paused_until IS NOT NULL AND c.ai_paused_until > now()
          THEN 'SOFIA_SKIPPED_CONVERSATION_PAUSED'
        ELSE NULL
      END AS reason
    FROM public.sofia_dispatch_outbox o
    JOIN public.shops s
      ON s.id = o.shop_id
    JOIN public.whatsapp_conversations c
      ON c.id = o.conversation_id
     AND c.shop_id = o.shop_id
    WHERE o.attempts < o.max_attempts
      AND (
        (o.status IN ('pending', 'retry') AND coalesce(o.next_attempt_at, now()) <= now())
        OR (o.status = 'processing' AND o.locked_at < now() - interval '5 minutes')
      )
  )
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = i.reason,
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
    FROM ineligible i
   WHERE o.id = i.id
     AND i.reason IS NOT NULL;

  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
      FROM public.sofia_dispatch_outbox o
      JOIN public.shops s
        ON s.id = o.shop_id
      JOIN public.whatsapp_conversations c
        ON c.id = o.conversation_id
       AND c.shop_id = o.shop_id
     WHERE o.attempts < o.max_attempts
       -- R50: o mesmo prazo, também aqui (now() é o mesmo da transação),
       -- salvo a confirmação de uma ação já feita (teto em max_attempts)
       AND (o.created_at >= now() - interval '15 minutes' OR o.acao_feita_em IS NOT NULL)
       AND coalesce(s.ai_auto_reply_enabled, false) IS TRUE
       AND (s.ai_paused_until IS NULL OR s.ai_paused_until <= now())
       AND c.status IN ('open', 'pending')
       AND coalesce(c.human_requested, false) IS FALSE
       AND c.assigned_to IS NULL
       AND c.pipeline_status = 'bot_active'
       AND (c.ai_paused_until IS NULL OR c.ai_paused_until <= now())
       AND (
         (o.status IN ('pending', 'retry') AND coalesce(o.next_attempt_at, now()) <= now())
         OR (o.status = 'processing' AND o.locked_at < now() - interval '5 minutes')
       )
     ORDER BY o.next_attempt_at NULLS FIRST, o.created_at, o.id
     FOR UPDATE OF o SKIP LOCKED
     LIMIT greatest(1, least(coalesce(p_batch_size, 20), 100))
  )
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         lock_token = gen_random_uuid(),
         locked_at = now(),
         updated_at = now()
    FROM candidates c
   WHERE o.id = c.id
  RETURNING o.*;
END;
$$;

-- O prazo conferido na hora do envio. O worker chama logo antes de reservar e
-- de cada envio ao WhatsApp, com a vez que o claim deu. true = ainda dentro
-- dos 15 minutos do recebimento e da vez de 5 minutos, pode enviar. false =
-- não envia: ou passou do prazo (a linha morre aqui por idade, com a vez
-- limpa, e conta na saúde), ou a vez já não vale (vencida: um claim pode
-- pegar a linha a qualquer momento; de outra tentativa; ou terminada), e
-- enviar seria arriscar responder duas vezes; a linha de vez vencida fica
-- como está e o próximo claim tenta de novo, se ainda no prazo. FOR UPDATE:
-- um claim que expira ao mesmo tempo espera esta decisão. Entre o true e o
-- envio ao WhatsApp sobram milissegundos (a chamada externa não entra na
-- transação); a vez de 5 minutos cobre essa folga.
-- p_modo diz o que o worker vai fazer:
--   'agir'           reservar/remarcar/cancelar ou enviar, sem ação feita antes
--                    nesta tentativa: prazo e vez; passou do prazo, a linha
--                    morre por idade.
--   'agir_apos_acao' outra ação na agenda depois de uma já feita no prazo:
--                    prazo e vez, mas a linha NÃO morre (a confirmação da
--                    primeira ainda pode sair).
--   'confirmar'      enviar a resposta que confirma uma ação feita no prazo, ou
--                    o resto de uma resposta que já começou a sair (o áudio
--                    depois do texto): só a vez; a idade vencida não barra
--                    (sem a confirmação o cliente não saberia da mudança).
-- Linha com acao_feita_em (ação já feita numa tentativa anterior): fora do
-- prazo, 'agir' e 'agir_apos_acao' devolvem false SEM matar a linha (ela só
-- espera a confirmação, que é reenviada no modo 'confirmar').
-- A vez é exigida em todos (viva e desta tentativa), senão outro worker já
-- assumiu e mandaria a mesma resposta.
CREATE OR REPLACE FUNCTION public.brizu_sofia_resposta_no_prazo(
  p_id uuid, p_lock_token uuid, p_modo text DEFAULT 'agir')
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_recebida timestamptz;
  v_vez_em timestamptz;
  v_acao timestamptz;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_modo IS NULL OR p_modo NOT IN ('agir', 'agir_apos_acao', 'confirmar') THEN
    RAISE EXCEPTION 'modo inválido: %', p_modo USING ERRCODE = '22023';
  END IF;
  SELECT o.created_at, o.locked_at, o.acao_feita_em INTO v_recebida, v_vez_em, v_acao
    FROM public.sofia_dispatch_outbox o
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_recebida >= now() - interval '15 minutes' OR p_modo = 'confirmar' THEN
    -- no prazo (ou confirmando), mas só com a vez viva (a mesma janela de 5
    -- min do claim)
    RETURN v_vez_em IS NOT NULL AND v_vez_em >= now() - interval '5 minutes';
  END IF;
  IF p_modo = 'agir_apos_acao' OR v_acao IS NOT NULL THEN
    -- passou do prazo: a nova ação não acontece, mas a linha fica para a
    -- confirmação da ação já feita
    RETURN false;
  END IF;
  -- (reserva desta mensagem já feita sem registro: confirmação perdida, para a
  -- equipe, como na expiração)
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                           THEN 'SOFIA_CONFIRMACAO_NAO_ENVIADA' ELSE 'SOFIA_EXPIRADA_POR_IDADE' END,
         acao_feita_em = CASE WHEN EXISTS (SELECT 1 FROM public.sofia_reserva_da_mensagem r
                              WHERE r.message_id = o.message_id AND r.shop_id = o.shop_id)
                              THEN now() END,
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token;
  RETURN false;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_sofia_resposta_no_prazo(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_resposta_no_prazo(uuid, uuid, text) TO service_role;

-- A ação na agenda foi feita no prazo (o worker chama logo depois de reservar,
-- remarcar ou cancelar) e, de novo, com o texto da confirmação, logo antes de
-- enviá-la. Marca acao_feita_em (a primeira vez) e dá à confirmação um teto
-- próprio de 5 tentativas a partir daqui (max_attempts, no limite de 50 da
-- tabela); com p_confirmacao, guarda o texto em payload->confirmacao_pendente
-- para a nova tentativa reenviar sem rodar o modelo nem agir de novo (a
-- limpeza zera o payload em 7 dias, com o texto). Só com a vez viva desta
-- tentativa (a mesma regra do prazo): false = não marcou.
CREATE OR REPLACE FUNCTION public.brizu_sofia_registrar_acao(
  p_id uuid, p_lock_token uuid, p_confirmacao text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_confirmacao IS NOT NULL
     AND (length(btrim(p_confirmacao)) = 0 OR length(p_confirmacao) > 4000) THEN
    RAISE EXCEPTION 'confirmação vazia ou longa demais' USING ERRCODE = '22023';
  END IF;
  UPDATE public.sofia_dispatch_outbox o
     SET acao_feita_em = coalesce(o.acao_feita_em, now()),
         max_attempts = CASE WHEN o.acao_feita_em IS NULL
                             THEN least(50, o.attempts + 5)
                             ELSE o.max_attempts END,
         -- guarda só o PRIMEIRO texto depois da ação (a confirmação): um texto
         -- posterior da mesma execução (desculpa, outra pergunta) não a troca
         payload = CASE WHEN p_confirmacao IS NULL OR o.payload ? 'confirmacao_pendente' THEN o.payload
                        ELSE o.payload || jsonb_build_object('confirmacao_pendente', p_confirmacao) END,
         updated_at = now()
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
     AND o.locked_at >= now() - interval '5 minutes';
  RETURN FOUND;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_sofia_registrar_acao(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_registrar_acao(uuid, uuid, text) TO service_role;

-- A nova tentativa achou a ação feita mas nenhum texto de confirmação guardado
-- (o worker caiu entre a ação e o envio): não há o que reenviar sem rodar o
-- modelo de novo. A linha morre agora com SOFIA_CONFIRMACAO_NAO_ENVIADA e o
-- gatilho abaixo leva a conversa à equipe. Só com a vez viva desta tentativa.
CREATE OR REPLACE FUNCTION public.brizu_sofia_confirmacao_para_equipe(
  p_id uuid, p_lock_token uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = 'SOFIA_CONFIRMACAO_NAO_ENVIADA',
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
     AND o.locked_at >= now() - interval '5 minutes'
     AND o.acao_feita_em IS NOT NULL;
  RETURN FOUND;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_sofia_confirmacao_para_equipe(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_confirmacao_para_equipe(uuid, uuid) TO service_role;

-- Uma linha com a ação feita que morre (teto de tentativas, loja desligada,
-- equipe assumiu, sem texto guardado) sem a confirmação entregue: a conversa
-- vai para a fila da equipe com o aviso. Gatilho, para valer em qualquer
-- caminho que mata a linha (o fail e o claim do schema inicial inclusive).
-- human_requested = true passa pela regra única do pedido de atendente
-- (brizu_pedido_humano_regra: fila, salvo atendimento humano ativo); o claim
-- já não entrega conversa com pedido de atendente à Sofia.
CREATE OR REPLACE FUNCTION private.brizu_sofia_confirmacao_nao_enviada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  UPDATE public.whatsapp_conversations c
     SET human_requested = true,
         priority = CASE WHEN c.priority IN ('critico', 'alto') THEN c.priority ELSE 'alto' END,
         aviso_para_equipe = 'Confirmação não enviada: a Sofia fez a ação na agenda, mas a '
                             || 'confirmação não chegou ao cliente. Avise o cliente.',
         aviso_para_equipe_em = clock_timestamp(),
         updated_at = now()
   WHERE c.id = NEW.conversation_id
     AND c.shop_id = NEW.shop_id;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_sofia_confirmacao_nao_enviada()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_sofia_confirmacao_nao_enviada ON public.sofia_dispatch_outbox;
CREATE TRIGGER trg_sofia_confirmacao_nao_enviada
  AFTER UPDATE OF status ON public.sofia_dispatch_outbox
  FOR EACH ROW
  WHEN (NEW.status = 'dead' AND OLD.status IS DISTINCT FROM 'dead'
        AND NEW.acao_feita_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_sofia_confirmacao_nao_enviada();

-- ---------------------------------------------------------------------------
-- 2. Limpeza diária
-- ---------------------------------------------------------------------------
-- Devolve, por item ligado, quantas linhas tratou. Um erro num item aborta a
-- execução inteira (nada pela metade) e o pg_cron registra a falha, que a
-- página de saúde mostra.
CREATE OR REPLACE FUNCTION private.brizu_limpar_sofia()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_res jsonb := '{}'::jsonb;
  v_item record;
  v_corte timestamptz;
  v_n integer;
  v_m integer;
  v_lote integer;
  v_inicio timestamptz;
BEGIN
  -- sempre, ligado ou não o item fila_payload: com a fila parada (nenhum
  -- claim rodando), a resposta velha morre por idade pelo menos aqui; em
  -- passagens de até 5000, até esvaziar ou até 2 min
  v_inicio := clock_timestamp();
  LOOP
    EXIT WHEN private.brizu_expirar_fila_da_sofia_por_idade() = 0
      OR clock_timestamp() - v_inicio > interval '2 minutes';
  END LOOP;
  FOR v_item IN
    SELECT item, dias FROM private.brizu_retencao_sofia WHERE ligado ORDER BY item
  LOOP
    v_corte := now() - make_interval(days => v_item.dias);
    v_n := 0;
    CASE v_item.item
      WHEN 'fila_payload' THEN
        -- pela data de RECEBIMENTO: nada sai depois de 15 min, então entregue
        -- ou morta há mais de 7 dias da chegada. Em lotes de 50000, mais
        -- antigas primeiro, até esvaziar ou até 2 min de orçamento por
        -- execução (mais de 1 milhão por dia; só um acúmulo acima disso fica
        -- para o dia seguinte). As linhas tocadas são só as já encerradas.
        v_inicio := clock_timestamp();
        LOOP
          -- linha travada por outra transação fica para a próxima passagem;
          -- ANY (ARRAY(...)): a seleção roda uma vez e a atualização vai pela pkey
          UPDATE public.sofia_dispatch_outbox o
             SET payload = '{}'::jsonb
           WHERE o.id = ANY (ARRAY(
             SELECT x.id FROM public.sofia_dispatch_outbox x
              WHERE x.status IN ('succeeded', 'dead')
                AND x.payload <> '{}'::jsonb
                AND x.created_at < v_corte
              ORDER BY x.created_at
              LIMIT 50000
              FOR UPDATE SKIP LOCKED));
          GET DIAGNOSTICS v_lote = ROW_COUNT;
          v_n := v_n + v_lote;
          EXIT WHEN v_lote < 50000 OR clock_timestamp() - v_inicio > interval '2 minutes';
        END LOOP;
      WHEN 'confirmacoes' THEN
        DELETE FROM private.sofia_confirmacoes_envio
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        DELETE FROM private.sofia_confirmacoes_acao
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_m = ROW_COUNT;
        v_n := v_n + v_m;
      WHEN 'action_recommendations' THEN
        v_n := public.cleanup_sofia_action_recommendations(v_item.dias);
      WHEN 'audit_log' THEN
        v_n := public.cleanup_sofia_audit_log(v_item.dias);
      WHEN 'customer_profiles' THEN
        v_n := public.cleanup_sofia_customer_profiles();
      WHEN 'manager_snapshots' THEN
        v_n := public.cleanup_sofia_manager_snapshots(v_item.dias);
      WHEN 'opportunities' THEN
        v_n := public.cleanup_sofia_opportunities(v_item.dias);
      WHEN 'quality_events' THEN
        v_n := public.cleanup_sofia_quality_events(v_item.dias);
      WHEN 'relationship_health' THEN
        v_n := public.cleanup_sofia_relationship_health(v_item.dias);
      WHEN 'relationship_hint_events' THEN
        v_n := public.cleanup_sofia_relationship_hint_events(v_item.dias);
      WHEN 'return_drift_snapshots' THEN
        v_n := public.cleanup_sofia_return_drift_snapshots(v_item.dias);
      WHEN 'return_predictions' THEN
        v_n := public.cleanup_sofia_return_predictions(v_item.dias);
      WHEN 'threads_equipe' THEN
        -- sem mensagem nova no prazo (updated_at da conversa não acompanha as
        -- mensagens); mensagens e confirmações saem junto (CASCADE)
        DELETE FROM public.sofia_threads t
         WHERE t.created_at < v_corte
           AND NOT EXISTS (
             SELECT 1 FROM public.sofia_messages m
              WHERE m.thread_id = t.id AND m.created_at >= v_corte);
        GET DIAGNOSTICS v_n = ROW_COUNT;
      WHEN 'sofia_actions' THEN
        -- só as terminadas; as pendentes e em execução ficam
        DELETE FROM public.sofia_actions a
         WHERE a.status IN ('succeeded', 'failed', 'canceled')
           AND coalesce(a.executed_at, a.updated_at) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
    END CASE;
    v_res := v_res || jsonb_build_object(v_item.item, coalesce(v_n, 0));
  END LOOP;
  RETURN v_res;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_limpar_sofia() FROM PUBLIC, anon, authenticated, service_role;

-- Rotina diária (só SQL, sem segredo). Sem pg_cron, só avisa (passo do
-- checklist de deploy: supabase/verificacoes/deploy-rotinas-agendadas.sql).
-- Quando a rotina foi (re)agendada: sem execução concluída 30 h depois disso, a
-- página de saúde acusa que ela nunca rodou (em vez de "em espera" para sempre).
CREATE TABLE IF NOT EXISTS private.brizu_limpeza_sofia_agenda (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  agendada_em timestamptz NOT NULL
);
REVOKE ALL ON TABLE private.brizu_limpeza_sofia_agenda FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_agendar_limpeza_sofia()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_limpeza_sofia: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  -- pela API só o servidor (service_role); sem JWT (migração, psql) passa
  IF coalesce(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  -- duas chamadas ao mesmo tempo não agendam a rotina duas vezes
  PERFORM pg_advisory_xact_lock(hashtext('brizu-limpeza-sofia'));

  -- já agendada como deve: não mexe (desagendar troca o jobid e o histórico de
  -- execuções que a página de saúde lê deixaria de valer)
  IF (SELECT count(*) FROM cron.job
       WHERE jobname = 'brizu-limpeza-sofia'
         AND active
         AND schedule = '30 3 * * *'
         AND command = 'SELECT private.brizu_limpar_sofia();') = 1 THEN
    -- sem a linha da agenda (restore parcial, limpeza à mão) não inventa uma
    -- data: a página trata a falta como falha fechada ("nunca concluiu")
    RETURN true;
  END IF;

  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'brizu-limpeza-sofia';

  PERFORM cron.schedule(
    'brizu-limpeza-sofia',
    '30 3 * * *',
    'SELECT private.brizu_limpar_sofia();'
  );
  INSERT INTO private.brizu_limpeza_sofia_agenda (agendada_em) VALUES (now())
  ON CONFLICT (unica) DO UPDATE SET agendada_em = excluded.agendada_em;
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_limpeza_sofia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_limpeza_sofia() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Estado real para a página de saúde (só o servidor)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.brizu_saude_da_fila_da_sofia()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_agendada boolean := false;
  v_status text;
  v_fim timestamptz;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  -- dinâmico: o banco sem pg_cron não tem o schema cron
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$
      SELECT count(*) = 1 FROM cron.job
       WHERE jobname = 'brizu-limpeza-sofia'
         AND active
         AND schedule = '30 3 * * *'
         AND command = 'SELECT private.brizu_limpar_sofia();'
    $q$ INTO v_agendada;
    IF to_regclass('cron.job_run_details') IS NOT NULL THEN
      EXECUTE $q$
        SELECT d.status, d.end_time
          FROM cron.job_run_details d
          JOIN cron.job j ON j.jobid = d.jobid
         WHERE j.jobname = 'brizu-limpeza-sofia'
           -- a última TERMINADA: a que está rodando agora não é falha nem sucesso
           AND d.end_time IS NOT NULL
         ORDER BY d.end_time DESC
         LIMIT 1
      $q$ INTO v_status, v_fim;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'limpeza_agendada', coalesce(v_agendada, false),
    'limpeza_ultimo_status', v_status,
    'limpeza_ultima_execucao', v_fim,
    'limpeza_agendada_em', (SELECT a.agendada_em FROM private.brizu_limpeza_sofia_agenda a),
    -- o '30 3 * * *' é no fuso do pg_cron (GMT no Supabase): a página mostra o real
    'limpeza_fuso', current_setting('cron.timezone', true),
    'itens', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'item', r.item, 'ligado', r.ligado, 'dias', r.dias) ORDER BY r.item), '[]'::jsonb)
                FROM private.brizu_retencao_sofia r),
    'expiradas_por_idade_24h', (SELECT count(*)
                                  FROM public.sofia_dispatch_outbox o
                                 WHERE o.last_error = 'SOFIA_EXPIRADA_POR_IDADE'
                                   AND o.updated_at >= now() - interval '24 hours'),
    -- mensagens da Sofia que SAÍRAM ao cliente e o banco recusou o registro em
    -- whatsapp_messages (registrarMensagemDaSofia): a equipe não as vê no
    -- Atendimento. Só o servidor grava esse evento; página só de super_admin.
    -- Usa o índice parcial integration_logs_sofia_sem_registro_idx (só estas
    -- linhas), sem varrer a tabela de logs.
    'enviadas_sem_registro_24h', (SELECT count(*)
                                    FROM public.integration_logs l
                                   WHERE l.provider = 'sofia'
                                     AND l.event = 'mensagem_enviada_sem_registro'
                                     AND l.created_at >= now() - interval '24 hours'),
    -- recebidas há mais de 17 min que ainda podem sair: com a rotina da fila
    -- rodando a cada minuto, o claim mata aos 15 as pendentes e as em
    -- processamento de lease vencido (5 min); 2 min de folga em cada prazo para
    -- não acusar a que acabou de passar. Estas mostram a fila parada.
    -- A confirmação de uma ação feita (acao_feita_em) não morre por idade e
    -- espera o backoff: parada só se a próxima tentativa venceu há mais de 2
    -- min sem claim, ou com a vez vencida há mais de 7 min.
    'paradas_na_fila', (SELECT count(*)
                          FROM public.sofia_dispatch_outbox o
                         WHERE (o.acao_feita_em IS NULL
                                AND o.created_at < now() - interval '17 minutes'
                                AND (o.status IN ('pending', 'retry')
                                     OR (o.status = 'processing'
                                         AND o.locked_at < now() - interval '7 minutes')))
                            OR (o.acao_feita_em IS NOT NULL
                                AND ((o.status IN ('pending', 'retry')
                                      AND coalesce(o.next_attempt_at, o.updated_at)
                                          < now() - interval '2 minutes')
                                     OR (o.status = 'processing'
                                         AND o.locked_at < now() - interval '7 minutes'))))
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_saude_da_fila_da_sofia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_saude_da_fila_da_sofia() TO service_role;

-- Sem a rotina, a cópia das mensagens dos clientes fica na fila sem prazo: a
-- migração falha fechada, inclusive sem pg_cron (como a 20261124002850, que
-- também exige o pg_cron para a fila da Sofia andar).
DO $agenda$
BEGIN
  IF public.brizu_agendar_limpeza_sofia() IS NOT TRUE THEN
    RAISE EXCEPTION 'R50: pg_cron ausente; a rotina brizu-limpeza-sofia não ficou agendada. Configure o pg_cron e aplique de novo';
  END IF;
END $agenda$;

COMMIT;
