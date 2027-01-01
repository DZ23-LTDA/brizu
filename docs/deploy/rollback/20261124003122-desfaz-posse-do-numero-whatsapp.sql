-- Rollback da 20261124003122 (posse do phone_number_id do WhatsApp).
-- Volte o app ANTES: o app novo grava e lê as colunas de posse (salvar, testar,
-- remover e o webhook da Meta). Apaga o gatilho, a função dele, o índice único e
-- as três colunas: a prova de posse já feita se perde, e o phone_number_id volta
-- a ser texto livre (o webhook do lote B segue recusando id de duas lojas).
-- A função fica no esquema private, fora do reconciliar-acl-funcoes.sql.
-- O app antigo lê o token da Meta só de secret_refs; o app novo o grava só
-- cifrado em credentials_enc. Depois de voltar o app, as lojas que salvaram a
-- Meta no app novo ficam sem envio até salvarem o token de novo, digitando-o
-- (lista no roteiro de deploy, item 1.36).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS brizu_guarda_posse_do_numero_whatsapp ON public.integration_providers;
DROP FUNCTION IF EXISTS private.brizu_guarda_posse_do_numero_whatsapp();
DROP INDEX IF EXISTS public.integration_providers_whatsapp_phone_number_id_unico;
ALTER TABLE public.integration_providers
  DROP COLUMN IF EXISTS phone_ownership_verified_by,
  DROP COLUMN IF EXISTS phone_ownership_waba_id,
  DROP COLUMN IF EXISTS phone_ownership_verified_at;

COMMIT;
