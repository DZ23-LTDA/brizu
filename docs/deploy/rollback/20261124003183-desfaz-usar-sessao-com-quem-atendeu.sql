-- Rollback da 20261124003183 ("Usar sessão" com quem atendeu). Volte o app ANTES: a tela chama
-- brizu_usar_sessao_do_pacote. As sessões usadas e as comissões criadas ficam; "Usar sessão" volta a não gerar comissão.
-- Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_usar_sessao_do_pacote(uuid, uuid, uuid, uuid);
ALTER TABLE private.sessoes_atendidas_do_pacote DROP COLUMN IF EXISTS pedido_id;
GRANT EXECUTE ON FUNCTION public.consume_package_session(uuid) TO authenticated;
COMMENT ON FUNCTION public.consume_package_session(uuid) IS
  'Baixa de 1 sessão do pacote do cliente. Pela sessão: operadores da agenda (dona, owner/admin/manager, recepção) e loja que pode escrever (read_only); autoriza, trava o pacote e autoriza de novo. Pelo servidor (service_role), como a reserva da Sofia.';

COMMIT;
