-- Rollback do índice da 20261124002970 (R50, lote 2), SEM travar
-- integration_logs: DROP INDEX CONCURRENTLY não roda dentro de BEGIN, por isso
-- este arquivo não tem transação (rodar com autocommit). Opcional: o índice
-- não atrapalha o app antigo. Rodar DEPOIS de
-- 20261124002970-desfaz-reserva-do-envio-da-sofia.sql.
--   psql -X -v ON_ERROR_STOP=1 -f docs/deploy/rollback/20261124002970-desfaz-indices-concurrently.sql

DROP INDEX CONCURRENTLY IF EXISTS public.integration_logs_sofia_a_revisar_idx;
