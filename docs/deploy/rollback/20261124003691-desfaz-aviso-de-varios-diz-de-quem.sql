-- Rollback da 20261124003691: brizu_cancelar_do_numero volta a enfileirar só as datas. Só troca de trecho; nenhum dado muda.
-- O app novo aceita o evento sem os ids, então a ordem entre app e banco é livre.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'rollback 3691: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text)',
$de$'horarios_ids', (SELECT jsonb_agg(b.id ORDER BY b.starts_at, b.id)
                                             FROM public.appointments b WHERE b.id = ANY (v_agora)),
                              'horarios', (SELECT jsonb_agg(b.starts_at ORDER BY b.starts_at, b.id)$de$,
$para$'horarios', (SELECT jsonb_agg(b.starts_at ORDER BY b.starts_at)$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
