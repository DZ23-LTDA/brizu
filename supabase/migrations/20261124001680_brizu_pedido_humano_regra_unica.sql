-- Pedido de atendente humano: UMA regra para todos que o gravam.
--
-- Quem marca human_requested = true hoje:
--   * o gatilho detect_human_handoff (palavra-chave na mensagem do cliente);
--   * enqueue_system_whatsapp_reply (resposta do sistema que chama um humano);
--   * o webhook da Evolution (src/routes/api/public/evolution-webhook/$instanceId.ts).
-- Os dois primeiros mantinham o horário antigo (COALESCE) e nenhum tirava o dono
-- de uma conversa já assumida. Resultado: a central humana mostrava um pedido
-- velho como se fosse novo, ou sumia com um pedido novo (a fila só mostra
-- conversas sem dono).
--
-- Regra (decisão do orquestrador em 2026-11-30, opção A):
--   * PEDIDO NOVO = transição human_requested false -> true. Renova
--     human_requested_at = now().
--   * Volta para a fila (assigned_to = NULL) só se o atendimento humano NÃO
--     está ativo. Ativo = tem dono, pipeline_status = 'human_active' e a pausa
--     da IA (ai_paused_until) ainda não venceu (ou não existe). Pausa vencida =
--     a mesma condição em que auto_resume_sofia_conversations já devolve a
--     conversa para a Sofia e tira o dono. Motivo: o gatilho dispara por
--     palavra-chave ("atendente", "humano", "gerente"); no meio de uma conversa
--     já assumida o cliente pode dizer "o atendente me falou..." e isso não pode
--     derrubar o operador para a fila. Com atendimento ativo o dono continua, o
--     horário é renovado e a central avisa o DONO.
--   * PEDIDO REPETIDO (true -> true): mantém o horário original, para não zerar
--     o escalonamento nem mandar o cliente para o fim da fila.
--
-- A regra mora num gatilho BEFORE da própria tabela: vale para qualquer escrita
-- (as duas funções do banco e o webhook), sem reescrever nenhuma delas.

CREATE OR REPLACE FUNCTION public.brizu_pedido_humano_regra()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  -- relógio real (não o início da transação): uma transação que esperou trava
  -- não pode avaliar a pausa nem carimbar o pedido com um horário velho
  v_agora timestamptz := clock_timestamp();
  v_base_dono uuid;
  v_base_pipeline text;
  v_base_pausa timestamptz;
  v_atendimento_ativo boolean;
BEGIN
  IF NOT COALESCE(NEW.human_requested, false) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND COALESCE(OLD.human_requested, false) THEN
    -- repetido: o pedido continua o mesmo, com o horário de quando começou
    -- (sem horário anterior, vale o gravado; só sem nenhum, o relógio)
    NEW.human_requested_at := COALESCE(OLD.human_requested_at, NEW.human_requested_at, v_agora);
    RETURN NEW;
  END IF;

  -- pedido novo: transição false -> true, ou conversa já criada pedindo humano
  NEW.human_requested_at := v_agora;

  -- o próprio comando decidiu a posse (gravou um dono diferente do anterior):
  -- respeita o dono e o estado gravados; só o horário é renovado. Os três
  -- escritores do pedido (gatilho de palavra-chave, resposta do sistema e
  -- webhook) nunca mexem em assigned_to, então caem no caminho de baixo.
  IF TG_OP = 'UPDATE' AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_base_dono := OLD.assigned_to;
    v_base_pipeline := OLD.pipeline_status;
    v_base_pausa := OLD.ai_paused_until;
  ELSE
    v_base_dono := NEW.assigned_to;
    v_base_pipeline := NEW.pipeline_status;
    v_base_pausa := NEW.ai_paused_until;
  END IF;
  -- pausa NULA com dono e human_active conta como ativo: a rotina que devolve
  -- para a Sofia (auto_resume_sofia_conversations) só age com pausa vencida,
  -- então sem pausa o atendimento humano segue até alguém devolver
  -- (assume_conversation sempre grava a pausa)
  v_atendimento_ativo := v_base_dono IS NOT NULL
    AND v_base_pipeline = 'human_active'
    AND (v_base_pausa IS NULL OR v_base_pausa > v_agora);

  IF v_atendimento_ativo THEN
    -- o operador está atendendo: continua com ele e o atendimento segue humano
    NEW.assigned_to := v_base_dono;
    NEW.pipeline_status := v_base_pipeline;
  ELSE
    -- na fila, aguardando atendente (mesma regra dos escritores: conversa
    -- encerrada continua encerrada)
    NEW.assigned_to := NULL;
    IF NEW.pipeline_status IS DISTINCT FROM 'closed' THEN
      NEW.pipeline_status := 'waiting_customer';
    END IF;
  END IF;  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.brizu_pedido_humano_regra() IS
  'Regra única do pedido de atendente humano (gatilho de whatsapp_conversations): pedido novo renova human_requested_at e volta para a fila salvo atendimento humano ativo; pedido repetido mantém o horário.';

-- função de gatilho: ninguém chama direto. (O PostgreSQL só confere EXECUTE
-- da função de gatilho ao CRIAR o gatilho; ao disparar, vale para qualquer papel
-- que escreva na tabela, inclusive service_role: provado no teste SQL.)
REVOKE ALL ON FUNCTION public.brizu_pedido_humano_regra() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.brizu_pedido_humano_regra() FROM anon, authenticated;

-- Saneamento dos pedidos pendentes gravados pelas regras antigas, ANTES do
-- gatilho (a central passa a mostrar só pedidos sem dono ou do próprio dono):
--  * pedido pendente com dono mas sem atendimento humano ativo volta para a
--    fila (senão ficaria invisível para todos, ex.: dono removido ou inativo);
--  * pedido pendente sem horário recebe o da última atualização da conversa
--    (melhor aproximação), para nenhuma escrita incidental carimbar um novo.
UPDATE public.whatsapp_conversations c
   SET assigned_to = NULL,
       pipeline_status = 'waiting_customer'
 WHERE c.human_requested
   AND c.assigned_to IS NOT NULL
   AND c.pipeline_status IS DISTINCT FROM 'closed'
   AND NOT (c.pipeline_status = 'human_active'
            AND (c.ai_paused_until IS NULL OR c.ai_paused_until > clock_timestamp()));

UPDATE public.whatsapp_conversations c
   SET human_requested_at = COALESCE(c.updated_at, c.created_at)
 WHERE c.human_requested
   AND c.human_requested_at IS NULL;

DROP TRIGGER IF EXISTS trg_wa_conv_pedido_humano ON public.whatsapp_conversations;
CREATE TRIGGER trg_wa_conv_pedido_humano
  BEFORE INSERT OR UPDATE
  ON public.whatsapp_conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.brizu_pedido_humano_regra();
