-- Rollback da 20261124002960 (R50: idade máxima da fila da Sofia e limpeza
-- diária). Volta o claim_sofia_dispatch_outbox ao do schema inicial (sem a
-- idade máxima), tira a rotina brizu-limpeza-sofia, a limpeza, a regra de
-- idade, os prazos e a saúde. Os índices (os três da fila e o da saúde em
-- integration_logs) NÃO saem aqui: DROP INDEX trava a tabela e o app está no
-- ar durante o rollback. Eles não atrapalham o app antigo; para tirá-los sem
-- travar, depois deste arquivo:
--   docs/deploy/rollback/20261124002960-desfaz-indices-concurrently.sql
-- Ordem OBRIGATÓRIA: primeiro volte o app para uma versão que não chama
-- public.brizu_saude_da_fila_da_sofia (o painel de saúde da Sofia); só então
-- rode este SQL. Sem a idade máxima, uma queda longa do app volta a soltar
-- respostas velhas quando a fila andar; sem a rotina, a cópia das mensagens
-- dos clientes fica na fila sem prazo. Payloads já zerados não voltam.
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    -- pelo jobid, como no resto do R50 (por nome depende de quem é o dono)
    PERFORM cron.unschedule(jobid) FROM cron.job
     WHERE jobname = 'brizu-limpeza-sofia';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_sofia_confirmacao_nao_enviada ON public.sofia_dispatch_outbox;
DROP FUNCTION IF EXISTS private.brizu_sofia_confirmacao_nao_enviada();
DROP FUNCTION IF EXISTS public.brizu_sofia_confirmacao_para_equipe(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_sofia_registrar_acao(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.brizu_saude_da_fila_da_sofia();
DROP FUNCTION IF EXISTS public.brizu_sofia_resposta_no_prazo(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.brizu_agendar_limpeza_sofia();
DROP FUNCTION IF EXISTS private.brizu_limpar_sofia();
DROP TABLE IF EXISTS private.brizu_retencao_sofia;
DROP TABLE IF EXISTS private.brizu_limpeza_sofia_agenda;
-- as colunas da confirmação pendente e do aviso (só catálogo). Uma confirmação
-- que ainda esperava reenvio volta ao comportamento antigo (o claim antigo
-- roda o modelo de novo); o texto guardado no payload fica até a mensagem sair.
ALTER TABLE public.sofia_dispatch_outbox DROP COLUMN IF EXISTS acao_feita_em;
ALTER TABLE public.whatsapp_conversations
  DROP COLUMN IF EXISTS aviso_para_equipe,
  DROP COLUMN IF EXISTS aviso_para_equipe_em;

-- o claim do schema inicial, como era antes da 20261124002960 (CREATE OR
-- REPLACE mantém o EXECUTE só do service_role)
CREATE OR REPLACE FUNCTION public.claim_sofia_dispatch_outbox(p_batch_size integer DEFAULT 20) RETURNS SETOF public.sofia_dispatch_outbox
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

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


DROP FUNCTION IF EXISTS private.brizu_expirar_fila_da_sofia_por_idade();

COMMIT;
