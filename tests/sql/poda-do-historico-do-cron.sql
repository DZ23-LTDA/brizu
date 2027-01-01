-- Migração 20261124003665: o histórico do pg_cron (cron.job_run_details) é podado depois de 15 dias.
--   * apaga o velho e preserva o que a vigia lê (9 dias);
--   * em blocos, com teto por execução; o que sobrar sai na seguinte;
--   * repetir não dá erro nem apaga mais nada;
--   * a rotina diária está agendada, tem linha na vigia, e ninguém da API a executa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
-- execuções da prova: a marca no comando separa das que o banco do ensaio já tiver
CREATE FUNCTION pg_temp.grava(_quantas integer, _idade interval, _terminou boolean DEFAULT true) RETURNS void
LANGUAGE sql AS $f$
  INSERT INTO cron.job_run_details (jobid, job_pid, database, username, command, status, start_time, end_time)
  SELECT (SELECT jobid FROM cron.job WHERE jobname = 'brizu-vigia-das-rotinas'), 1, current_database(), 'postgres',
         'prova-da-poda', 'succeeded', now() - _idade, CASE WHEN _terminou THEN now() - _idade END
    FROM generate_series(1, _quantas)
$f$;
CREATE FUNCTION pg_temp.restam(_mais_velhas_que interval) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM cron.job_run_details
   WHERE command = 'prova-da-poda' AND start_time < now() - _mais_velhas_que
$f$;

DO $$
BEGIN
  -- o histórico velho do próprio banco sairia junto e atrapalharia a contagem
  DELETE FROM cron.job_run_details WHERE coalesce(end_time, start_time) < now() - interval '15 days';

  PERFORM pg_temp.grava(25, interval '16 days');
  PERFORM pg_temp.grava(1, interval '40 days', false);   -- nunca terminou: conta o começo
  PERFORM pg_temp.grava(3, interval '9 days');
  PERFORM pg_temp.grava(2, interval '0');

  PERFORM pg_temp.confere(private.brizu_podar_historico_do_cron(10, 2) = 20, 'o teto por execução é bloco x voltas');
  PERFORM pg_temp.confere(pg_temp.restam(interval '15 days') = 6, 'o que passou do teto fica para a próxima');
  PERFORM pg_temp.confere(private.brizu_podar_historico_do_cron() = 6, 'a seguinte leva o resto');
  PERFORM pg_temp.confere(pg_temp.restam(interval '15 days') = 0, 'nada com mais de 15 dias');
  PERFORM pg_temp.confere(pg_temp.restam(interval '8 days') = 3, 'o de 9 dias fica');
  PERFORM pg_temp.confere((SELECT count(*) FROM cron.job_run_details WHERE command = 'prova-da-poda') = 5,
                          'o recente fica');
  PERFORM pg_temp.confere(private.brizu_podar_historico_do_cron() = 0, 'repetir não apaga nem falha');

  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(active) AND bool_and(schedule = '47 4 * * *')
                             FROM cron.job WHERE jobname = 'brizu-podar-historico-do-cron'), 'rotina diária agendada');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_rotinas
                                   WHERE nome = 'brizu-podar-historico-do-cron' AND NOT pela_rota), 'linha na vigia');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS p(papel)
                 WHERE has_function_privilege(p.papel, 'private.brizu_podar_historico_do_cron(integer,integer)', 'EXECUTE')),
    'ninguém da API executa');
END $$;

ROLLBACK;
