-- Desfaz 20261124002830 (barrar sessão revogada).
-- URGÊNCIA (o gancho derrubando a API): só a primeira linha e o NOTIFY já voltam
-- ao comportamento de antes, sem tocar no app:
--   ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';
-- O roteiro de ACL do corte cita as duas funções: reverter o commit junto.
-- Volta completa: PRIMEIRO o app sem a chamada de brizu_sessao_viva (ela ficaria
-- "Unavailable" em toda função logada), depois este arquivo inteiro.
-- Antes deste, desfazer a 20261124003085 e a 20261124003080, que usam
-- brizu_sessao_viva (a política do Storage não deixa apagar a função).

-- Tudo numa transação: se o RESET for recusado, nada é apagado. Apagar a função
-- com o gancho ainda ligado derrubaria a API inteira.

BEGIN;

ALTER ROLE authenticator RESET pgrst.db_pre_request;

DO $conferir$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) c
              WHERE c LIKE 'pgrst.db_pre_request=%brizu_barrar_sessao_revogada%') THEN
    RAISE EXCEPTION 'o gancho continua ligado (painel ou outro banco): desligue antes';
  END IF;
END
$conferir$;

DROP FUNCTION IF EXISTS public.brizu_barrar_sessao_revogada();
DROP FUNCTION IF EXISTS public.brizu_sessao_viva();

DO $desfazer$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002830';
  END IF;
END
$desfazer$;

COMMIT;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
