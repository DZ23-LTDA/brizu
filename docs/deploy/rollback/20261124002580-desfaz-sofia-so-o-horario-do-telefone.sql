-- Rollback da 20261124002580 (F27-4A).
-- Voltar o app junto: a Sofia chama estas funções. ATENÇÃO: o app anterior age
-- por identificador sem conferir o dono; só desfaça com a Sofia pausada.
-- Cancelamentos e remarcações já feitos ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.brizu_whatsapp_cancelar(uuid, text, uuid, text);
DROP FUNCTION IF EXISTS public.brizu_whatsapp_remarcar(uuid, text, uuid, timestamptz);
DROP FUNCTION IF EXISTS private.brizu_whatsapp_abrir(uuid, text, uuid);
COMMIT;
