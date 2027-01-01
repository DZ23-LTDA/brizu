-- Rollback da 20261124003271 (comprovante do convidado). Volte o app antes (a rota do pagamento chama a
-- função). Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_comprovante_do_convidado(uuid, uuid, uuid);

COMMIT;
