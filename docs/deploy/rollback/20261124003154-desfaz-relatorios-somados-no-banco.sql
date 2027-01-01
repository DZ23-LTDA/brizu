-- Rollback da 20261124003154 (as contas de Relatórios no banco). Volte o app ANTES: /admin/relatorios
-- chama a rotina e, sem ela, mostra "Não foi possível carregar". Nenhum dado muda.
-- Depois, REGERE a ACL do corte a partir do banco (gerar-reconciliar-acl-funcoes.sql) ou volte o
-- commit: o reconciliar-acl-funcoes.sql deste commit cita a rotina e falha sem ela.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_relatorio_da_loja(uuid, date, date);

COMMIT;
