-- Limpeza (migração 20261124003070): saem read_beauty_onboarding_schedule_v2, sync_beauty_onboarding_services e
-- sync_beauty_onboarding_team, que ninguém chamava. Prova:
--   * as três deixaram de existir; as que ficaram (read_beauty_onboarding_schedule, _services e _team) seguem
--     de pé (a limpeza não apagou a mais), e o gatilho beauty_schedule_* de business_hours também;
--   * nenhuma OUTRA função ou procedimento, em qualquer esquema que não seja de sistema, menciona as três (a
--     mesma conferência que a migração faz antes do DROP), e a conferência DETECTA uma função, um procedimento e
--     uma função de outro esquema plantados (prova de que não é vazia por defeito).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

DO $$
DECLARE
  v_existem int;
  v_ficaram int;
  v_mencionam int;
BEGIN
  SELECT count(*) INTO v_existem FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('read_beauty_onboarding_schedule_v2', 'sync_beauty_onboarding_services', 'sync_beauty_onboarding_team');
  PERFORM pg_temp.confere(v_existem = 0, 'as três funções não existem mais: ' || v_existem);

  SELECT count(*) INTO v_ficaram FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('read_beauty_onboarding_schedule', 'read_beauty_onboarding_services', 'read_beauty_onboarding_team');
  PERFORM pg_temp.confere(v_ficaram = 3, 'as três leituras que ficaram continuam: ' || v_ficaram);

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
     AND pg_catalog.pg_get_functiondef(p.oid) ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)';
  PERFORM pg_temp.confere(v_mencionam = 0, 'nenhuma função menciona os três nomes: ' || v_mencionam);
END $$;

-- a conferência enxerga o que mencionar: uma função em public, um PROCEDIMENTO, uma função em OUTRO esquema e uma
-- rotina de MESMO NOME em outro esquema (a migração exclui as três pelo OID da assinatura, não pelo nome)
CREATE FUNCTION public.zz_prova_menciona_read() RETURNS void LANGUAGE sql AS
  $f$ SELECT 'read_beauty_onboarding_schedule_v2'::text; $f$;
CREATE PROCEDURE public.zz_prova_procedimento_services() LANGUAGE sql AS
  $f$ SELECT 'sync_beauty_onboarding_services'::text; $f$;
CREATE SCHEMA zz_prova_esquema;
CREATE FUNCTION zz_prova_esquema.menciona_team() RETURNS void LANGUAGE sql AS
  $f$ SELECT 'sync_beauty_onboarding_team'::text; $f$;
CREATE FUNCTION zz_prova_esquema.sync_beauty_onboarding_services() RETURNS void LANGUAGE sql AS
  $f$ SELECT 1; $f$;
-- as três originais, de volta só para esta prova (mesma assinatura): a guarda da migração as exclui pelo OID
CREATE FUNCTION public.read_beauty_onboarding_schedule_v2(_shop_id uuid) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT NULL::jsonb; $f$;
CREATE FUNCTION public.sync_beauty_onboarding_services(_shop_id uuid, _expected_revision text, _services jsonb) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT NULL::jsonb; $f$;
CREATE FUNCTION public.sync_beauty_onboarding_team(_shop_id uuid, _expected_revision text, _professionals jsonb) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT NULL::jsonb; $f$;
DO $$
DECLARE
  v_por_oid int;
  v_por_nome int;
BEGIN
  -- o filtro EXATO da migração: exclui as três pelo OID da assinatura; enxerga as quatro plantadas
  SELECT count(*) INTO v_por_oid
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%'
     AND n.nspname <> 'information_schema'
     AND p.prokind IN ('f', 'p')
     AND p.oid NOT IN (
       'public.read_beauty_onboarding_schedule_v2(uuid)'::regprocedure,
       'public.sync_beauty_onboarding_services(uuid, text, jsonb)'::regprocedure,
       'public.sync_beauty_onboarding_team(uuid, text, jsonb)'::regprocedure
     )
     AND pg_catalog.pg_get_functiondef(p.oid) ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)';
  PERFORM pg_temp.confere(v_por_oid = 4,
    'a conferência da migração detecta a função, o procedimento, a função de outro esquema e a de mesmo nome plantados: ' || v_por_oid);

  -- a exclusão PELO NOME (o que a migração NÃO faz) deixaria passar a de mesmo nome em outro esquema
  SELECT count(*) INTO v_por_nome
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%'
     AND n.nspname <> 'information_schema'
     AND p.prokind IN ('f', 'p')
     AND p.proname NOT IN ('read_beauty_onboarding_schedule_v2', 'sync_beauty_onboarding_services', 'sync_beauty_onboarding_team')
     AND pg_catalog.pg_get_functiondef(p.oid) ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)';
  PERFORM pg_temp.confere(v_por_nome = 3, 'a exclusão pelo nome perderia a rotina de mesmo nome: ' || v_por_nome);
  RAISE NOTICE 'OK: onboarding sem chamador removido e sem referência';
END $$;

-- job do pg_cron: a conferência da migração e o passo 34 do pré-voo enxergam um comando agendado que mencione uma
-- das funções, inclusive em maiúsculas (esquema cron plantado só se o banco não tiver o pg_cron; com o pg_cron real
-- o job é plantado com UPDATE/INSERT nas colunas obrigatórias; tudo desfeito pelo ROLLBACK)
DO $$
DECLARE
  v_antes bigint;
  v_depois bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobid bigserial, jobname text, schedule text NOT NULL, command text NOT NULL);
  END IF;
  EXECUTE $q$SELECT count(*) FROM cron.job
               WHERE command ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)'$q$
     INTO v_antes;
  IF NOT EXISTS (SELECT 1 FROM cron.job) THEN
    INSERT INTO cron.job (jobname, schedule, command) VALUES ('zz_prova', '* * * * *', 'SELECT 1');
  END IF;
  UPDATE cron.job SET command = 'SELECT public.SYNC_BEAUTY_ONBOARDING_TEAM(NULL, NULL, NULL)'
   WHERE jobid = (SELECT min(jobid) FROM cron.job);
  EXECUTE $q$SELECT count(*) FROM cron.job
               WHERE command ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)'$q$
     INTO v_depois;
  PERFORM pg_temp.confere(v_depois >= 1, 'a conferência de cron.job enxerga o job plantado (também em maiúsculas): ' || v_antes || ' -> ' || v_depois);
  RAISE NOTICE 'OK: cron.job conferido';
END $$;

ROLLBACK;
