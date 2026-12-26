-- Desfaz 20261124003427. Voltar primeiro o app e, se aplicada, a 003430 (usa private.brizu_emitente).
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.brizu_emitente_da_comanda(uuid);
DROP FUNCTION IF EXISTS private.brizu_emitente(uuid);
NOTIFY pgrst, 'reload schema';
COMMIT;
