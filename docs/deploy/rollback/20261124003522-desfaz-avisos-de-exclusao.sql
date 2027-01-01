-- Desfaz a 20261124003522. Volte o app ANTES (ele envia pela fila). Os avisos ainda na fila NÃO saem.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job AS j WHERE j.jobname = 'brizu-avisos-de-exclusao';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3522 (desfazer): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('private.brizu_avisos_de_exclusao', 'email IS NOT NULL AND created_at < pg_catalog.now() - interval ''35 hours'''),
      ('private.brizu_r49_provas_antes', $de$,
  $para$('private.brizu_r49_provas_antes', $para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP TRIGGER zz_brizu_aviso_de_exclusao ON public.account_deletion_requests;
DROP FUNCTION public.brizu_agendar_avisos_de_exclusao();
DROP FUNCTION public.brizu_avisos_de_exclusao_falhos();
DROP FUNCTION public.brizu_registrar_aviso_de_exclusao(uuid, text);
DROP FUNCTION public.brizu_avisos_de_exclusao_a_enviar(integer);
DROP FUNCTION private.brizu_aviso_de_exclusao_enfileirar();
DROP FUNCTION private.brizu_aviso_de_exclusao_confirmado(uuid, text);
DROP TABLE private.brizu_avisos_de_exclusao;

COMMIT;

NOTIFY pgrst, 'reload schema';
