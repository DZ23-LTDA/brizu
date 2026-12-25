-- Desfaz 20261124003320 (a conta banida sai na hora).
-- Primeiro o app (a versão que não chama brizu_encerrar_sessoes; com ele, bloquear uma conta avisaria
-- erro ao encerrar as sessões), depois este SQL. O token da conta banida segue recusado pela 20261124003381.
-- Regere a ACL do corte ou volte o commit. Nada gravado se perde.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_encerrar_sessoes(uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
