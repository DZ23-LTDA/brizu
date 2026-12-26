-- F23 (LGPD): a cópia dos telefones antigos some 30 dias depois de gravada.
--
-- A 20261124002390 (forma canônica do telefone da ficha) guarda em
-- private.brizu_f23_telefone_antes o telefone de antes de cada ficha que a
-- normalização mudou, SÓ para o rollback dela. A janela de rollback é de 30 dias
-- depois do deploy; passado esse prazo, guardar o número antigo não tem mais
-- finalidade (LGPD: necessidade e eliminação).
--
-- Como a 2390 e esta migração vão juntas no primeiro deploy, apagar a tabela
-- aqui zeraria a janela no mesmo dia. Em vez disso, uma rotina diária do pg_cron
-- (brizu-retencao-telefone-antes, 04:37, no padrão de brizu-retencao-remocoes da
-- 20261124002200) apaga cada linha 30 dias depois de gravada (gravado_em, que é
-- a hora em que a normalização rodou: a do deploy da 2390). A tabela fica, vazia,
-- como estrutura: private.brizu_f23_normalizar_fichas() e o teste
-- tests/sql/telefone-canonico.sql continuam gravando nela, e o rollback da 2390
-- já lida com a tabela vazia (depois da janela, não há telefone para devolver).
--
-- As duas funções ficam em private, com dono postgres e sem EXECUTE para anon,
-- authenticated ou service_role: só a rotina do banco (que roda como postgres)
-- e o deploy as chamam. A migração falha se o pg_cron faltar ou se a rotina não
-- ficar agendada e ativa (sem rotina, o dado ficaria guardado para sempre).
--
-- Rollback: docs/deploy/rollback/20261124002650-desfaz-retencao-telefone-antes.sql

BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_aplicar_retencao_telefone_antes()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  _apagados integer;
BEGIN
  DELETE FROM private.brizu_f23_telefone_antes
   WHERE gravado_em < now() - interval '30 days';
  GET DIAGNOSTICS _apagados = ROW_COUNT;
  RETURN _apagados;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_aplicar_retencao_telefone_antes() IS
  'F23 (LGPD): apaga o telefone de antes da normalização 30 dias depois de gravado (fim da janela de rollback da 20261124002390). Devolve quantas linhas saíram.';
ALTER FUNCTION private.brizu_aplicar_retencao_telefone_antes() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_aplicar_retencao_telefone_antes()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_agendar_retencao_telefone_antes()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_retencao_telefone_antes: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-retencao-telefone-antes') THEN
    PERFORM cron.unschedule('brizu-retencao-telefone-antes');
  END IF;
  PERFORM cron.schedule(
    'brizu-retencao-telefone-antes',
    '37 4 * * *',
    'SELECT private.brizu_aplicar_retencao_telefone_antes();'
  );
  RETURN true;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_agendar_retencao_telefone_antes() IS
  'F23 (LGPD): agenda a rotina diária brizu-retencao-telefone-antes (04:37). Devolve false, com aviso, se o pg_cron faltar.';
ALTER FUNCTION private.brizu_agendar_retencao_telefone_antes() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_agendar_retencao_telefone_antes()
  FROM PUBLIC, anon, authenticated, service_role;

-- Sem a rotina, o telefone antigo ficaria guardado para sempre: aqui o pg_cron
-- é obrigatório (a 20261124000000 já o cria) e a migração falha se ele faltar ou
-- se a rotina não ficar agendada.
-- (em dois passos: num OR, o Postgres pode conferir o cron.job antes de agendar)
DO $agenda$
DECLARE
  _agendou boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'pg_cron ausente: a retenção da cópia dos telefones antigos (LGPD) não pode ficar sem rotina';
  END IF;
  _agendou := private.brizu_agendar_retencao_telefone_antes();
  IF _agendou IS NOT TRUE THEN
    RAISE EXCEPTION 'rotina brizu-retencao-telefone-antes não foi agendada';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job
                  WHERE jobname = 'brizu-retencao-telefone-antes' AND active) THEN
    RAISE EXCEPTION 'rotina brizu-retencao-telefone-antes não ficou agendada e ativa';
  END IF;
END $agenda$;

COMMIT;
