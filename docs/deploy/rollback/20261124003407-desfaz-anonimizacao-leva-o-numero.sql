-- Desfaz 20261124003407. Voltar antes da volta da 3279.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3279 (volta): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
  '
    (''private.brizu_ficha_numero'', ''client_id'', ''apagar''),', '');

COMMIT;
