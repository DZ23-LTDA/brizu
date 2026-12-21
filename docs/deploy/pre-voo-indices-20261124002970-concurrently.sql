-- PASSO ANTES DO DEPLOY da 20261124002970 (R50, lote 2): cria o índice da
-- contagem das revisões da Sofia em integration_logs SEM bloquear escrita
-- (CREATE INDEX CONCURRENTLY). Rodar com autocommit, FORA de transação, e antes
-- do db push. Depois, a migração 20261124002970 não constrói nada (CREATE INDEX
-- IF NOT EXISTS, mesmo nome e definição).
--
-- Cuidados:
--   * CONCURRENTLY não roda dentro de BEGIN; por isso este arquivo não tem transação.
--   * Se uma construção anterior falhou e deixou um índice INVÁLIDO com o mesmo nome,
--     o IF NOT EXISTS pula e a migração recusa. Conferir antes:
--     SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid::regclass::text = 'public.integration_logs_sofia_a_revisar_idx';
--     com indisvalid = false: DROP INDEX CONCURRENTLY dele e rodar de novo.
--     O bloco do fim confere e falha se ficou faltando ou inválido.
--
-- Gerado a partir da definição da migração 20261124002970 (mesmo texto, com
-- CONCURRENTLY): se a definição mudar, este arquivo muda junto
-- (tests/unit/sofia-paineis-estado-real.test.ts confere).

CREATE INDEX CONCURRENTLY IF NOT EXISTS integration_logs_sofia_a_revisar_idx
  ON public.integration_logs (created_at)
  WHERE provider = 'sofia' AND event = 'envio_a_revisar';

DO $valida$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i
                   JOIN pg_class c ON c.oid = i.indexrelid
                  WHERE c.relname = 'integration_logs_sofia_a_revisar_idx'
                    AND c.relnamespace = 'public'::regnamespace
                    AND i.indisvalid) THEN
    RAISE EXCEPTION 'R50: índice integration_logs_sofia_a_revisar_idx faltando ou inválido. DROP INDEX CONCURRENTLY dele e rode de novo o passo 2.5 do roteiro';
  END IF;
END $valida$;
