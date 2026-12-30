-- Rollback da 20261124003601 (a nota fiscal da comanda). Volte o app ANTES.
-- ATENÇÃO: as notas pedidas, os XML e os PDF guardados se perdem. As notas emitidas continuam no emissor. Antes de rodar,
-- copie private.brizu_notas e private.brizu_nota_arquivos e espere não haver nota em 'enviando' ou 'conferindo': sem o
-- registro, a mesma comanda poderia virar duas notas quando a migração voltasse.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $cron$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'brizu-notas-fiscais';
  END IF;
END $cron$;

DO $lgpd$
DECLARE
  v_antes text := pg_get_functiondef('private.lgpd_decisao_por_tabela()'::regprocedure);
  v_linha constant text := E'\n    (''private.brizu_notas'', ''client_id'', ''manter''),';
BEGIN
  IF position(v_linha IN v_antes) = 0 THEN
    RAISE EXCEPTION 'private.lgpd_decisao_por_tabela() mudou de forma: tire a decisão de private.brizu_notas à mão';
  END IF;
  EXECUTE replace(v_antes, v_linha, '');
END $lgpd$;

DROP FUNCTION public.brizu_agendar_notas_fiscais();
DROP FUNCTION public.brizu_notas_conferir_ja(uuid);
DROP FUNCTION public.brizu_emissor_aviso_segredo(uuid);
DROP FUNCTION public.brizu_emissor_aviso_gravar(uuid, uuid, uuid, uuid, text);
DROP FUNCTION public.brizu_nota_presa_avisada(uuid);
DROP FUNCTION public.brizu_notas_presas();
DROP FUNCTION public.brizu_nota_guardar(uuid, text, text);
DROP FUNCTION public.brizu_notas_a_baixar(integer);
DROP FUNCTION public.brizu_nota_resultado(uuid, uuid, text, text, text, uuid, integer);
DROP FUNCTION public.brizu_notas_reservar(integer);
DROP FUNCTION public.brizu_nota_pedir(uuid, uuid, uuid, text, text);
DROP FUNCTION public.brizu_nota_ver(uuid, uuid, uuid);
DROP FUNCTION private.brizu_nota_ainda_vale(uuid, integer);
DROP FUNCTION private.brizu_nota_conta(uuid);
DROP FUNCTION private.brizu_emissor_pronto(uuid);
DROP TABLE private.brizu_emissor_aviso;
DROP TABLE private.brizu_nota_arquivos;
DROP TABLE private.brizu_notas;
COMMIT;

NOTIFY pgrst, 'reload schema';
