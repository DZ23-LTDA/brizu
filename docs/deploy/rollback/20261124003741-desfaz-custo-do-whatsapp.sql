-- Rollback da 20261124003741 (custo de WhatsApp). Volte o app ANTES. As tarifas cadastradas somem; a auditoria fica.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_plataforma_whatsapp_do_mes(date);
DROP FUNCTION public.brizu_plataforma_definir_tarifa_whatsapp(uuid, numeric);
-- criado depois do deploy (indices-pos-deploy.sql), então pode não existir
DROP INDEX IF EXISTS public.whatsapp_messages_saida_created_idx;
DROP TABLE private.brizu_tarifa_whatsapp;

NOTIFY pgrst, 'reload schema';
COMMIT;
