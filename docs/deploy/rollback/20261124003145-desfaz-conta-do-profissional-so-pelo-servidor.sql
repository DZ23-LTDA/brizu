-- Desfaz a 20261124003145 (a conta do profissional só é ligada ou solta pelo servidor).
-- Apaga o gatilho zz_professionals_conta_so_pelo_servidor e a função dele, e devolve a
-- authenticated o EXECUTE de public.save_professional_with_services.
-- Depois deste rollback volta o limite da 3120: dono e administrador gravam professionals.user_id
-- direto pela API. O app não depende do gatilho (nenhuma tela grava user_id); não é preciso voltar o app.
-- O roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql desta versão tira authenticated de
-- save_professional_with_services: depois deste rollback, use o roteiro da versão anterior.
-- Uma transação só.
BEGIN;

DROP TRIGGER IF EXISTS zz_professionals_conta_so_pelo_servidor ON public.professionals;
DROP FUNCTION IF EXISTS private.brizu_conta_do_profissional_so_pelo_servidor();
GRANT EXECUTE ON FUNCTION public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[]) TO authenticated;

-- tira a versão do histórico: sem isso o próximo deploy a daria como aplicada e não a reaplicaria
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003145';
  END IF;
END
$historico$;

COMMIT;
