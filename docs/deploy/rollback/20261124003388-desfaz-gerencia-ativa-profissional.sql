-- Rollback da 20261124003388 (a gerente desativa e reativa profissional). Volte o app ANTES: a tela nova chama
-- a função e, sem ela, falha para todos. Com o app antigo, só a dona e a sócia desativam. Nenhum dado volta: quem foi desativado continua assim.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.brizu_ativar_profissional(uuid, uuid, boolean);

COMMIT;
