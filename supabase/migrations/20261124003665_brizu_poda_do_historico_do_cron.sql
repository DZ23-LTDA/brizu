-- Poda do histórico do pg_cron.
--
-- cron.job_run_details nunca era podado: só a varredura de cobrança grava cerca de 1.440 linhas por dia, e a vigia das
-- rotinas (20261124003660) lê a tabela a cada 5 minutos e a cada abertura da aba Rotinas. Fica o que tem até 15 dias;
-- a vigia lê 9.
--
-- Em blocos, com teto por execução (5.000 x 40 = 200 mil linhas, muito acima do que entra num dia): o acumulado antigo
-- sai ao longo dos dias, sem uma exclusão gigante. Apaga o histórico das rotinas do usuário que as agenda (postgres);
-- a política do próprio pg_cron não deixa mexer no de outro usuário.
--
-- Desfazer: docs/deploy/rollback/20261124003665-desfaz-poda-do-historico-do-cron.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_podar_historico_do_cron(_bloco integer DEFAULT 5000, _voltas integer DEFAULT 40)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_total integer := 0;
  v_saiu integer;
BEGIN
  -- sem pg_cron (banco de teste) não há o que podar
  IF pg_catalog.to_regclass('cron.job_run_details') IS NULL THEN
    RETURN 0;
  END IF;
  FOR i IN 1.._voltas LOOP
    -- a execução que nunca terminou conta pelo começo
    EXECUTE $q$
      DELETE FROM cron.job_run_details
       WHERE runid IN (SELECT d.runid FROM cron.job_run_details AS d
                        WHERE coalesce(d.end_time, d.start_time) < pg_catalog.now() - interval '15 days'
                        ORDER BY d.runid
                        LIMIT $1)
    $q$ USING _bloco;
    GET DIAGNOSTICS v_saiu = ROW_COUNT;
    v_total := v_total + v_saiu;
    EXIT WHEN v_saiu < _bloco;
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_podar_historico_do_cron(integer, integer) FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.brizu_rotinas (nome, prazo, pela_rota, perde, titulo) VALUES
  ('brizu-podar-historico-do-cron', interval '26 hours', false, 'O histórico das rotinas cresce sem parar e a conferência fica lenta.', 'Limpeza do histórico das rotinas');

DO $$
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.schedule('brizu-podar-historico-do-cron', '47 4 * * *', 'SELECT private.brizu_podar_historico_do_cron();');
  END IF;
END $$;

COMMIT;
