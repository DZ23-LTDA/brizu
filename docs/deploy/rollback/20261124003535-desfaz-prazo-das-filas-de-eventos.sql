-- Desfaz a 20261124003535: as filas voltam a não ter prazo. O que já saiu não volta.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;
SELECT pg_temp.trocar('private.brizu_descartar_vencidos(integer)',
$de$  -- prazo das filas de eventos (1.274). Falha aqui não desfaz o que já saiu acima
  BEGIN
    v_apagados := v_apagados || private.brizu_podar_filas(_lote);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
    v_falhas := v_falhas || pg_catalog.jsonb_build_object('filas', v_estado);
  END;

$de$, $para$$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION private.brizu_podar_filas(integer);
DROP FUNCTION private.brizu_evento_encerrado(uuid, timestamptz);
DROP FUNCTION private.brizu_so_ids(jsonb);
COMMENT ON COLUMN public.whatsapp_campaign_delivery_reconciliations.evidence IS NULL;
DROP INDEX IF EXISTS public.brizu_conciliacoes_outbox_idx;
DROP INDEX IF EXISTS public.brizu_filas_encerradas_sem_entrega_idx;
COMMIT;
