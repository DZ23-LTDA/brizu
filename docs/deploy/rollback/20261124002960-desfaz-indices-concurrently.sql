-- Rollback dos índices da 20261124002960 (R50), SEM travar a fila da Sofia
-- nem integration_logs:
-- DROP INDEX CONCURRENTLY não roda dentro de BEGIN, por isso este arquivo não
-- tem transação (rodar com autocommit). Opcional: os índices não atrapalham o
-- claim antigo. Rodar DEPOIS de 20261124002960-desfaz-idade-e-limpeza-da-sofia.sql.
--   psql -X -v ON_ERROR_STOP=1 -f docs/deploy/rollback/20261124002960-desfaz-indices-concurrently.sql

DROP INDEX CONCURRENTLY IF EXISTS public.sofia_dispatch_outbox_expirada_por_idade_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.sofia_dispatch_outbox_em_processamento_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.sofia_dispatch_outbox_payload_a_zerar_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.integration_logs_sofia_sem_registro_idx;
