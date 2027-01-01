-- Desfaz 20261124003630: remove a contagem de quem receberia a campanha. O app
-- precisa voltar antes: a confirmação do disparo chama essa função e, sem ela,
-- não deixa enviar. Nenhum dado é apagado.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_campanha_publico(uuid);

COMMIT;
