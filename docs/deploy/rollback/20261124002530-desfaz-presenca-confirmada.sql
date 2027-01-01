-- Rollback da 20261124002530 (F27-2: presença confirmada pelo cliente).
-- Voltar o app junto: o webhook chama brizu_confirmar_presenca e a agenda lê
-- client_confirmed_at. As confirmações já gravadas se perdem com a coluna.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_confirmar_presenca(uuid, text);
DROP TRIGGER IF EXISTS brizu_presenca_do_cliente ON public.appointments;
DROP FUNCTION IF EXISTS private.brizu_presenca_do_cliente();
ALTER TABLE public.appointments DROP COLUMN IF EXISTS client_confirmed_at;

COMMIT;
