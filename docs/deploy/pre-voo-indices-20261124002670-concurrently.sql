-- PASSO ANTES DO DEPLOY da 20261124002670: cria os cinco índices da fila SEM bloquear
-- escrita em outbox_events (CREATE INDEX CONCURRENTLY). Rodar com autocommit, FORA de
-- transação, e antes do db push. Depois, a migração 20261124002670 vira no-op
-- (CREATE INDEX IF NOT EXISTS, mesmos nomes e definições).
--
-- Cuidados:
--   * CONCURRENTLY não roda dentro de BEGIN; por isso este arquivo não tem transação.
--   * Se uma construção anterior falhou e deixou um índice INVÁLIDO com o mesmo nome,
--     o IF NOT EXISTS pula e a migração seguinte deixaria o índice inválido. Conferir
--     antes: SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid::regclass::text LIKE 'public.idx_outbox_fila%';
--     índice com indisvalid = false: DROP INDEX CONCURRENTLY dele e rodar de novo.
--   * Ensaio no contêiner temporário: ver o G0 e a mensagem do commit.
--
-- Gerado a partir das definições da migração 20261124002670 (mesmo texto, com
-- CONCURRENTLY): se a definição mudar, este arquivo muda junto.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_fila_msg_imediato
  ON public.outbox_events (created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NULL
    AND COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_fila_outros_imediato
  ON public.outbox_events (created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NULL
    AND NOT COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_fila_msg_retentativa
  ON public.outbox_events (next_attempt_at, created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NOT NULL
    AND COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_fila_outros_retentativa
  ON public.outbox_events (next_attempt_at, created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NOT NULL
    AND NOT COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outbox_fila_recuperacao_campanha
  ON public.outbox_events (lease_expires_at, created_at, id)
  WHERE status = 'PROCESSING'
    AND event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
    AND delivery_started_at IS NULL
    AND lease_expires_at IS NOT NULL;

