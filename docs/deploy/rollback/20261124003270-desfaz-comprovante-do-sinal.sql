-- Rollback da 20261124003270 (comprovante do sinal). Volte o app antes (a tela do comprovante chama
-- estas funções). Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_agendamentos_com_comprovante(uuid[]);
DROP FUNCTION IF EXISTS public.brizu_comprovante_do_sinal(uuid);
DROP FUNCTION IF EXISTS private.brizu_montar_comprovante(uuid);
DROP FUNCTION IF EXISTS private.brizu_sem_cpf(text);

COMMIT;
