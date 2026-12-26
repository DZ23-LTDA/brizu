-- PASSO ANTES DO DEPLOY da 20261124002960 (R50): cria os três índices da fila da
-- Sofia e o da saúde dela em integration_logs SEM bloquear escrita em
-- sofia_dispatch_outbox nem em integration_logs (CREATE INDEX CONCURRENTLY).
-- Rodar com autocommit, FORA de transação, e antes do db push. Depois, a migração
-- 20261124002960 não constrói nada (CREATE INDEX IF NOT EXISTS, mesmos nomes e
-- definições).
--
-- Cuidados:
--   * CONCURRENTLY não roda dentro de BEGIN; por isso este arquivo não tem transação.
--   * Se uma construção anterior falhou e deixou um índice INVÁLIDO com o mesmo nome,
--     o IF NOT EXISTS pula e a migração seguinte deixaria o índice inválido. Conferir
--     antes: SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid::regclass::text LIKE 'public.sofia_dispatch_outbox_%_idx' OR indexrelid::regclass::text = 'public.integration_logs_sofia_sem_registro_idx';
--     índice com indisvalid = false: DROP INDEX CONCURRENTLY dele e rodar de novo.
--     O bloco do fim confere e falha se algum ficou faltando ou inválido.
--
-- Gerado a partir das definições da migração 20261124002960 (mesmo texto, com
-- CONCURRENTLY): se a definição mudar, este arquivo muda junto
-- (tests/unit/sofia-paineis-estado-real.test.ts confere).

CREATE INDEX CONCURRENTLY IF NOT EXISTS sofia_dispatch_outbox_expirada_por_idade_idx
  ON public.sofia_dispatch_outbox (updated_at)
  WHERE last_error = 'SOFIA_EXPIRADA_POR_IDADE';

CREATE INDEX CONCURRENTLY IF NOT EXISTS sofia_dispatch_outbox_em_processamento_idx
  ON public.sofia_dispatch_outbox (locked_at)
  WHERE status = 'processing';

CREATE INDEX CONCURRENTLY IF NOT EXISTS sofia_dispatch_outbox_payload_a_zerar_idx
  ON public.sofia_dispatch_outbox (created_at)
  WHERE status IN ('succeeded', 'dead') AND payload <> '{}'::jsonb;

CREATE INDEX CONCURRENTLY IF NOT EXISTS integration_logs_sofia_sem_registro_idx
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
