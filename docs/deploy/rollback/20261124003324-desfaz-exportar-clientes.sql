-- Rollback da 20261124003324 (exportar clientes). Volte o app ANTES: a tela nova chama as funções. Os registros das
-- exportações já feitas ficam em audit_logs, de propósito: eles contam quem levou a lista e quando.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.brizu_exportacoes_de_clientes(uuid);
DROP FUNCTION IF EXISTS public.brizu_exportar_clientes(uuid, boolean);

COMMIT;
