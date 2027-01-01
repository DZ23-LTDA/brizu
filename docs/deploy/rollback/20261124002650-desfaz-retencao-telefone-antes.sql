-- Rollback da 20261124002650 (retenção da cópia dos telefones antigos da F23).
-- Rode como postgres:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <este arquivo>
--
-- Desagenda a rotina brizu-retencao-telefone-antes e apaga as duas funções. A
-- tabela private.brizu_f23_telefone_antes fica como está (é da 20261124002390).
-- O que a rotina JÁ apagou não volta: o telefone antigo de uma ficha só existia
-- nessa cópia, e apagá-lo depois de 30 dias é a finalidade da migração (LGPD).
-- Sem a rotina, as linhas que ainda estão na tabela voltam a ficar guardadas
-- até alguém apagá-las.

BEGIN;

DO $desagenda$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-retencao-telefone-antes') THEN
    PERFORM cron.unschedule('brizu-retencao-telefone-antes');
  END IF;
END $desagenda$;

DROP FUNCTION IF EXISTS private.brizu_agendar_retencao_telefone_antes();
DROP FUNCTION IF EXISTS private.brizu_aplicar_retencao_telefone_antes();

COMMIT;
