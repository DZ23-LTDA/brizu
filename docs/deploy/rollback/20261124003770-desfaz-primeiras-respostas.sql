-- Desfaz 20261124003770. Antes, voltar o app. Apaga as respostas do cadastro (e o "dispensado"), só a chave
-- 'primeiras_respostas'; as outras chaves de integrations_state ficam como estão.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION public.brizu_dispensar_comece_por_aqui(uuid);
DROP FUNCTION public.brizu_responder_cadastro(uuid, text, text, text);
DROP FUNCTION private.brizu_exige_dona_principal_no_comeco(uuid);
UPDATE public.shop_onboarding_state
   SET integrations_state = integrations_state - 'primeiras_respostas'
 WHERE integrations_state ? 'primeiras_respostas';
NOTIFY pgrst, 'reload schema';
COMMIT;
