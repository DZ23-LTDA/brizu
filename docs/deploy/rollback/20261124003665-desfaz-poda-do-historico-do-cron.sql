-- Desfaz 20261124003665: tira a poda diária do histórico do pg_cron. O que já foi apagado não volta (é só histórico de
-- execução). Rode antes do desfazer da 20261124003660, que remove a tabela da vigia.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'brizu-podar-historico-do-cron';
  END IF;
END $$;

-- sem a linha a vigia não fecharia o aviso que estivesse aberto
UPDATE public.platform_notifications AS n SET resolved_at = pg_catalog.now()
  FROM private.brizu_rotinas AS r
 WHERE r.nome = 'brizu-podar-historico-do-cron' AND n.id = r.aviso_id AND n.resolved_at IS NULL;
DELETE FROM private.brizu_rotinas WHERE nome = 'brizu-podar-historico-do-cron';

DROP FUNCTION private.brizu_podar_historico_do_cron(integer, integer);

COMMIT;
