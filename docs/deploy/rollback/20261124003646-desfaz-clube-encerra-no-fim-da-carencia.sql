-- Rollback da 20261124003646: o encerramento agendado do clube (public.brizu_encerrar_clube, ramo _agora = false) volta a
-- gravar acaba_em = private.brizu_clube_pago_ate(x.id), sem o tratamento do atraso. Só troca de trecho; nenhum dado muda.
-- Depois disso, um clube atrasado encerrado "no fim do período" volta a encerrar na hora (comportamento anterior ao conserto).
-- Primeiro volte o app, se ele já dependia do novo comportamento.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'rollback 3646: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar('public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid)',
$de$SET acaba_em = CASE WHEN private.brizu_clube_pago_ate(x.id) > v_hoje THEN private.brizu_clube_pago_ate(x.id) ELSE private.brizu_clube_pago_ate(x.id) + 30 END, encerramento_id = _pedido_id$de$,
$para$SET acaba_em = private.brizu_clube_pago_ate(x.id), encerramento_id = _pedido_id$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
