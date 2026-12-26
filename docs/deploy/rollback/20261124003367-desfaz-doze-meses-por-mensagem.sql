-- Desfaz a 003367: para o apagamento por prazo. O que já foi apagado NÃO volta. Rodar depois de voltar o app anterior.
-- As marcas de segurar_ate são perdidas: se houver alguma, anote antes (select id, segurar_ate ... where segurar_ate is not null).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_apagar_conversas_vencidas(integer);
DROP INDEX public.whatsapp_messages_created_at_idx;
ALTER TABLE public.whatsapp_conversations DROP COLUMN segurar_ate;

COMMIT;
