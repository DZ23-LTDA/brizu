-- Desfaz 20261124003430. Voltar primeiro o app.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.brizu_meu_recibo(uuid);
DROP FUNCTION IF EXISTS public.brizu_meus_recibos(uuid[]);
NOTIFY pgrst, 'reload schema';
COMMIT;
