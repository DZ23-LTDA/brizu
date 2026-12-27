-- Rollback da 20261124003530 (a ficha apagada não deixa sobra). Sobe e volta JUNTO com a 20261124003325: volte o app, depois
-- este arquivo, e em seguida o da 20261124003325. Entre os dois, desfazer uma importação com contato no Google dá erro.
-- Contato de importação desfeita que ainda está na fila NÃO se perde: a linha fica, a rotina segue apagando no Google, e o
-- motivo continua aceito. O aviso no fim diz quantos são; com a fila vazia, rode este arquivo de novo para tirar o
-- motivo. Motivo que outra migração acrescentou também fica.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE private.brizu_fora_a_apagar IN ACCESS EXCLUSIVE MODE;

DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sales_hint_events;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_action_recommendations;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_customer_profiles;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_opportunities;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_relationship_health;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_relationship_hint_events;
DROP TRIGGER IF EXISTS exige_ficha_que_existe ON public.sofia_return_predictions;
DROP FUNCTION IF EXISTS private.brizu_analise_exige_ficha();

DO $$
DECLARE
  v_regra text; v_motivos text[]; v_lista text; v_na_fila integer;
BEGIN
  SELECT pg_get_constraintdef(k.oid) INTO v_regra FROM pg_constraint k
   WHERE k.conrelid = 'private.brizu_fora_a_apagar'::regclass AND k.conname = 'brizu_fora_a_apagar_motivo_check';
  SELECT array_agg(m.achado[1] ORDER BY m.n) INTO v_motivos
    FROM regexp_matches(v_regra, '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(achado, n);
  SELECT string_agg(quote_literal(x.motivo) || '::text', ', ' ORDER BY x.n) INTO v_lista
    FROM unnest(v_motivos) WITH ORDINALITY AS x(motivo, n);
  -- a regra tem de ser só a lista: outra forma não se remonta sem perder parte dela
  IF v_lista IS NULL OR v_regra IS DISTINCT FROM 'CHECK ((motivo = ANY (ARRAY[' || v_lista || '])))' THEN
    RAISE EXCEPTION 'a regra dos motivos de private.brizu_fora_a_apagar não é a lista esperada: %', coalesce(v_regra, 'não existe');
  END IF;
  SELECT count(*) INTO v_na_fila FROM private.brizu_fora_a_apagar f WHERE f.motivo = 'importacao_desfeita';
  IF v_na_fila > 0 THEN
    RAISE WARNING '% contato(s) de importação desfeita ainda na fila do Google: ficam nela, e o motivo continua aceito; rode este arquivo de novo com a fila vazia', v_na_fila;
  ELSIF 'importacao_desfeita' = ANY (v_motivos) THEN
    SELECT string_agg(quote_literal(x.motivo), ', ' ORDER BY x.n) INTO v_lista
      FROM unnest(array_remove(v_motivos, 'importacao_desfeita')) WITH ORDINALITY AS x(motivo, n);
    ALTER TABLE private.brizu_fora_a_apagar DROP CONSTRAINT brizu_fora_a_apagar_motivo_check;
    EXECUTE format('ALTER TABLE private.brizu_fora_a_apagar ADD CONSTRAINT brizu_fora_a_apagar_motivo_check CHECK (motivo IN (%s))', v_lista);
  END IF;
END
$$;

COMMIT;
