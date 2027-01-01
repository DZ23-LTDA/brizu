-- Rollback da 20261124003105 (cancelar pelo QR do check-in com a regra do /horario).
-- Volte o app ANTES: cancelByToken (src/lib/agenda-v2.functions.ts) chama esta
-- função; o app anterior cancelava pelo cancel_appointment direto. Cancelamentos
-- já feitos ficam (com cancellation_reason = 'cliente_link'). Depois, REGERE a
-- ACL do corte a partir do banco (gerar-reconciliar-acl-funcoes.sql) ou volte o
-- commit: o reconciliar-acl-funcoes.sql atual ainda cita a rotina e falha sem ela.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_cancelar_pelo_checkin(text);

COMMIT;
