-- Desfaz 20261124003632. Antes, voltar o app. O que já foi aprovado continua: estabelecimentos, vínculos e auditoria.
-- Os ramos escolhidos nos pedidos pendentes se perdem.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION public.brizu_plataforma_decidir_reivindicacao(uuid, uuid, text, text, text, text, text, text);
DROP FUNCTION public.brizu_plataforma_pedidos_de_reivindicacao(uuid);
ALTER TABLE public.pre_registration_claim_requests DROP COLUMN ramos;
COMMIT;
NOTIFY pgrst, 'reload schema';
