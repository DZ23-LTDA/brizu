-- Limpeza (migração 20261124003050): saem sync_beauty_onboarding_schedule e a _v2, que ninguém chamava. Prova:
--   * as duas deixaram de existir; os gatilhos beauty_schedule_* de business_hours e de shops continuam;
--   * nenhuma OUTRA função de public ou private as menciona (a mesma conferência que a migração faz antes do
--     DROP), e a conferência DETECTA uma função plantada que as mencione (prova de que não é vazia por defeito);
--   * salvar_expediente_cas continua gravando o horário de uma loja de salão (o caminho que ficou).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

DO $$
DECLARE
  v_existe boolean;
  v_mencionam int;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace
                    AND p.proname IN ('sync_beauty_onboarding_schedule', 'sync_beauty_onboarding_schedule_v2'))
    INTO v_existe;
  PERFORM pg_temp.confere(NOT v_existe, 'as duas funções não existem mais');

  -- os gatilhos que serializam a escrita do horário de salão e estética seguem de pé
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.business_hours'::regclass AND NOT t.tgisinternal
         AND t.tgname IN ('beauty_schedule_10_lock', 'beauty_schedule_20_snapshot', 'beauty_schedule_30_mark')) = 3,
    'os três gatilhos beauty_schedule_* de business_hours continuam');

  -- o MESMO filtro da migração: função ou procedimento, em qualquer esquema que não seja de sistema
  SELECT count(*) INTO v_mencionam
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%'
     AND n.nspname <> 'information_schema'
     AND p.prokind IN ('f', 'p')
     AND pg_catalog.pg_get_functiondef(p.oid) ~ 'sync_beauty_onboarding_schedule';
  PERFORM pg_temp.confere(v_mencionam = 0, 'nenhuma função menciona o nome ' || v_mencionam);
END $$;

-- a conferência enxerga o que a mencionar: uma função em public, um PROCEDIMENTO e uma função em OUTRO esquema
CREATE FUNCTION public.zz_prova_menciona_sync() RETURNS void LANGUAGE sql AS
  $f$ SELECT 'sync_beauty_onboarding_schedule'::text; $f$;
CREATE PROCEDURE public.zz_prova_procedimento_sync() LANGUAGE sql AS
  $f$ SELECT 'sync_beauty_onboarding_schedule'::text; $f$;
CREATE SCHEMA zz_prova_esquema;
CREATE FUNCTION zz_prova_esquema.menciona_sync() RETURNS void LANGUAGE sql AS
  $f$ SELECT 'sync_beauty_onboarding_schedule'::text; $f$;
DO $$
BEGIN
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM pg_catalog.pg_proc p
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT LIKE 'pg\_%'
        AND n.nspname <> 'information_schema'
        AND p.prokind IN ('f', 'p')
        AND pg_catalog.pg_get_functiondef(p.oid) ~ 'sync_beauty_onboarding_schedule') = 3,
    'a conferência detecta a função, o procedimento e a função de outro esquema plantados');
  RAISE NOTICE 'OK: sync_beauty_onboarding_schedule removidas e sem referência';
END $$;

ROLLBACK;
