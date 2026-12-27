-- Rollback da 20261124003530 (a ficha apagada não deixa sobra). Volte antes o app e, se for o caso, a 20261124003325: sem
-- esta, desfazer uma importação com contato no Google dá erro e não apaga nada.
-- Se a fila ainda tem contato de importação desfeita, este arquivo PARA: espere a rotina esvaziar.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE private.brizu_fora_a_apagar IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar WHERE motivo = 'importacao_desfeita') THEN
    RAISE EXCEPTION 'há contato de importação desfeita a apagar no Google em private.brizu_fora_a_apagar; veja o começo deste arquivo';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sales_hint_events;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_action_recommendations;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_customer_profiles;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_opportunities;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_relationship_health;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_relationship_hint_events;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_return_predictions;
DROP FUNCTION IF EXISTS private.brizu_analise_exige_ficha();

ALTER TABLE private.brizu_fora_a_apagar DROP CONSTRAINT brizu_fora_a_apagar_motivo_check;
ALTER TABLE private.brizu_fora_a_apagar ADD CONSTRAINT brizu_fora_a_apagar_motivo_check
  CHECK (motivo IN ('anonimizada', 'conta_excluida', 'nao_gravado', 'saida_da_equipe'));

COMMIT;
