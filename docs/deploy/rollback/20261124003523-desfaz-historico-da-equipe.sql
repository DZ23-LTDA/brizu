-- Rollback da 20261124003523 (histórico da equipe em Acessos). Volte o app ANTES: o novo lê o histórico pela rotina que sai.
-- Nenhum registro se perde: a auditoria fica como está.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_historico_da_equipe(uuid, uuid, timestamptz, uuid);
DROP FUNCTION private.brizu_quem_no_historico(uuid, uuid);
DROP INDEX public.platform_audit_log_equipe_idx;

COMMIT;
