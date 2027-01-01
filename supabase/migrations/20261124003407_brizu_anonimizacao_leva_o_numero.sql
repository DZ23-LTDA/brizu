-- A tabela da 3279 entra na lista do que se apaga na anonimização. Fica no fim da fila porque a 3350 recria a
-- lista inteira: dentro da 3279 a linha se perderia.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3407: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

CREATE TEMP TABLE lista_antes ON COMMIT DROP AS SELECT * FROM private.lgpd_decisao_por_tabela();

-- a lista do que se apaga na anonimização
SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),
    (''private.brizu_ficha_numero'', ''client_id'', ''apagar''),');

-- nada do que havia some
DO $$
BEGIN
  IF EXISTS (SELECT * FROM lista_antes EXCEPT SELECT * FROM private.lgpd_decisao_por_tabela()) THEN
    RAISE EXCEPTION '3407: a lista da anonimização perdeu linhas';
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
