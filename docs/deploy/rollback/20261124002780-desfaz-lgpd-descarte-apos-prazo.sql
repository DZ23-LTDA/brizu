-- Rollback da 20261124002780 (LGPD fase 2, F4: descarte depois do prazo).
-- O que a rotina já apagou NÃO volta (o descarte é irreversível): este script
-- tira a rotina, as funções, a porta da guarda e as tabelas de prazo.
--  * Com prazo APROVADO, o script RECUSA, a menos que a sessão confirme:
--    SET brizu.rollback_2780_prazos_aprovados = 'sim';
--    a aprovação fica só em platform_audit_log (ação lgpd_prazo_retencao) e
--    precisa ser refeita quando a F4 voltar.
-- Voltar o app JUNTO = reverter o commit da F4 inteiro. Rodar ANTES do
-- rollback da 20261124002620. Devolve public.guard_immutable ao corpo da
-- 20261124000000, byte a byte.
BEGIN;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '10s';
DO $guarda$
DECLARE v_aprovado boolean := false;
BEGIN
  IF to_regclass('private.lgpd_prazos_retencao') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE private.lgpd_prazos_retencao IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM private.lgpd_prazos_retencao WHERE situacao = ''aprovado'')' INTO v_aprovado;
  END IF;
  IF v_aprovado AND current_setting('brizu.rollback_2780_prazos_aprovados', true) IS DISTINCT FROM 'sim' THEN
    RAISE EXCEPTION 'rollback da 2780: há prazo de retenção aprovado; confirme com SET brizu.rollback_2780_prazos_aprovados = ''sim'' (a aprovação fica só no platform_audit_log)';
  END IF;
END $guarda$;

DO $cron$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-descarte') THEN
    PERFORM cron.unschedule('brizu-lgpd-descarte');
  END IF;
END $cron$;

-- a guarda volta a recusar tudo, como na 20261124000000
CREATE OR REPLACE FUNCTION public.guard_immutable() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  raise exception 'immutable record: % on %', tg_op, tg_table_name;
end;
$$;

DROP FUNCTION IF EXISTS public.lgpd_prazos_retencao(uuid);
DROP FUNCTION IF EXISTS public.lgpd_definir_prazo_retencao(uuid, text, integer, boolean);
DROP FUNCTION IF EXISTS public.lgpd_prazo_aprovado(text);
DROP FUNCTION IF EXISTS private.lgpd_agendar_descarte();
DROP FUNCTION IF EXISTS private.lgpd_aplicar_descarte(integer, integer);
DROP FUNCTION IF EXISTS private.lgpd_descarte_pode_apagar(regclass, jsonb);
DROP FUNCTION IF EXISTS private.lgpd_tabelas_do_descarte();
DROP TABLE IF EXISTS private.lgpd_descarte_em_curso;
DROP TABLE IF EXISTS private.lgpd_descarte_falhas;
DROP TABLE IF EXISTS private.lgpd_fichas_descartadas;
DROP TABLE IF EXISTS private.lgpd_prazos_retencao;

-- nada sobrou
DO $confere$
BEGIN
  IF to_regclass('private.lgpd_prazos_retencao') IS NOT NULL
     OR to_regclass('private.lgpd_fichas_descartadas') IS NOT NULL
     OR to_regclass('private.lgpd_descarte_falhas') IS NOT NULL
     OR to_regclass('private.lgpd_descarte_em_curso') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname IN ('public', 'private')
                   AND p.proname IN ('lgpd_prazos_retencao', 'lgpd_definir_prazo_retencao', 'lgpd_prazo_aprovado',
                                     'lgpd_agendar_descarte', 'lgpd_aplicar_descarte', 'lgpd_descarte_pode_apagar',
                                     'lgpd_tabelas_do_descarte'))
     OR (to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-descarte'))
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.guard_immutable()'::regprocedure) THEN
    RAISE EXCEPTION 'rollback da 2780 incompleto';
  END IF;
END $confere$;

COMMIT;
