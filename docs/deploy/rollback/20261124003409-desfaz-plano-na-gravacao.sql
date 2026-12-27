-- Desfaz 20261124003409_brizu_plano_na_gravacao.sql: consumo do serviço, prêmio, mensagem da equipe e arquivo voltam a passar pela porta
-- que tinham, e com o plano vencido a equipe deixa de poder responder no WhatsApp ao cliente que tem horário marcado.
-- private.brizu_exige_plano() é da 20261124003395 e continua: aqui só sai o trecho da 3409. Volte o app antes. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP POLICY "Brizu plano em dia para enviar arquivo" ON storage.objects;
DROP POLICY "Brizu plano em dia para trocar arquivo" ON storage.objects;
DROP TRIGGER a0_exige_plano ON public.service_consumption_templates;
DROP TRIGGER a0_exige_plano ON public.loyalty_rewards;
DROP TRIGGER a0_exige_plano ON public.loyalty_redemptions;
DROP TRIGGER a0_exige_plano ON public.whatsapp_messages;

DO $troca$
DECLARE
  v_def text := pg_get_functiondef('private.brizu_exige_plano()'::regprocedure);
  v_meu constant text := E'\n     OR private.brizu_honra_o_combinado(TG_TABLE_NAME, CASE WHEN TG_OP = ''UPDATE'' THEN to_jsonb(OLD) END, v_linha)';
BEGIN
  IF position(v_meu IN v_def) = 0 THEN
    RAISE EXCEPTION '3409: private.brizu_exige_plano não tem mais o trecho esperado: confira antes de voltar';
  END IF;
  EXECUTE replace(v_def, v_meu, '');
END $troca$;
DROP FUNCTION private.brizu_honra_o_combinado(text, jsonb, jsonb);
COMMIT;
