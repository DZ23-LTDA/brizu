-- Rollback da 20261124003598 (exportar para o contador). Volte o app ANTES: a tela nova chama as funções. Os registros das
-- exportações já feitas ficam em audit_logs, de propósito: eles contam quem levou o arquivo e quando. Avisos na fila seguem
-- o prazo dela (20261124003433).
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.brizu_exportacoes_para_o_contador(uuid);
DROP FUNCTION IF EXISTS public.brizu_exportar_para_o_contador(uuid, date, date);

COMMIT;
