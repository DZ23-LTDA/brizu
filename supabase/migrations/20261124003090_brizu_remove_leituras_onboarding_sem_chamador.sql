-- Limpeza (R026/F20): saem read_beauty_onboarding_schedule, read_beauty_onboarding_services e
-- read_beauty_onboarding_team, que NINGUÉM chama. Prova de que nada usa (a migração repete a parte do banco ao
-- rodar): nenhuma tela, função do servidor, teste, script, doc, Edge Function ou workflow as referencia (só a
-- definição, os GRANTs, o roteiro de ACL do corte, o types.ts gerado e os rollbacks); as três só eram chamadas
-- pelas sync_beauty_onboarding_* que saíram nas migrações 20261124003050 e 20261124003070; nenhum gatilho, view ou
-- política depende delas (o DROP sem CASCADE para se algo depender).
-- Esta migração faz a conferência e PARA se alguma OUTRA função ou procedimento, ou algum job do pg_cron, as
-- mencionar. As três saem da busca pelo OID da assinatura exata (não pelo nome): uma rotina de outro esquema ou outra
-- sobrecarga com o mesmo nome não escapa. A busca ignora maiúsculas (o PostgreSQL dobra o nome sem aspas). O texto
-- da definição inclui comentários e literais, então citar o nome também para a migração (lado seguro).
-- Rollback (recria as três, com os mesmos GRANTs):
-- docs/deploy/rollback/20261124003090-recria-leituras-onboarding-sem-chamador.sql.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT LIKE 'pg\_%'
       AND n.nspname <> 'information_schema'
       AND p.prokind IN ('f', 'p')
       AND p.oid NOT IN (
         'public.read_beauty_onboarding_schedule(uuid)'::regprocedure,
         'public.read_beauty_onboarding_services(uuid)'::regprocedure,
         'public.read_beauty_onboarding_team(uuid)'::regprocedure
       )
       AND pg_catalog.pg_get_functiondef(p.oid) ~* '(read_beauty_onboarding_schedule|read_beauty_onboarding_services|read_beauty_onboarding_team)'
  ) THEN
    RAISE EXCEPTION 'leituras de onboarding sem chamador: outra função ou procedimento ainda as menciona; nada foi apagado';
  END IF;
END
$$;

-- Um chamador registrado como TEXTO não aparece no pg_proc: um job do pg_cron guarda o comando em cron.job.command.
-- Quando o esquema cron existe, a mesma conferência vale para os comandos agendados (dinâmico: o esquema pode não
-- existir, e a migração tem de rodar nos dois casos). O pré-voo (passo 34) lista esses jobs antes do push.
DO $$
DECLARE
  v_jobs bigint := 0;
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$SELECT count(*) FROM cron.job
                 WHERE command ~* '(read_beauty_onboarding_schedule|read_beauty_onboarding_services|read_beauty_onboarding_team)'$q$
       INTO v_jobs;
    IF v_jobs > 0 THEN
      RAISE EXCEPTION 'leituras de onboarding sem chamador: % job(s) do pg_cron ainda as mencionam (cron.job.command); nada foi apagado', v_jobs;
    END IF;
  END IF;
END
$$;

DROP FUNCTION public.read_beauty_onboarding_schedule(uuid);
DROP FUNCTION public.read_beauty_onboarding_services(uuid);
DROP FUNCTION public.read_beauty_onboarding_team(uuid);

COMMIT;
