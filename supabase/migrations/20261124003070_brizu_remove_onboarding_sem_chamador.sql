-- Limpeza (R026/F20): saem read_beauty_onboarding_schedule_v2, sync_beauty_onboarding_services e
-- sync_beauty_onboarding_team, que NINGUÉM chama. Prova de que nada usa (a migração repete a parte do banco ao
-- rodar): nenhuma tela, função do servidor, teste, script, doc, Edge Function ou workflow as referencia (só a
-- definição, os GRANTs, o roteiro de ACL do corte e o types.ts gerado); a read_..._schedule_v2 só era chamada pela
-- sync_beauty_onboarding_schedule_v2, que saiu na 20261124003050; nenhum gatilho, view ou política depende delas
-- (o DROP sem CASCADE para se algo depender).
-- Ficam, ainda sem chamador e fora deste lote: read_beauty_onboarding_schedule, read_beauty_onboarding_services e
-- read_beauty_onboarding_team (eram chamadas só por estas); candidatas à próxima limpeza.
-- Esta migração faz a conferência e PARA se alguma OUTRA função ou procedimento, ou algum job do pg_cron, as mencionar. Rollback (recria as
-- três, com os mesmos GRANTs): docs/deploy/rollback/20261124003070-recria-funcoes-onboarding-sem-chamador.sql.
BEGIN;

-- O DROP sem CASCADE já para se um gatilho, uma view ou uma política depender das funções. O que o catálogo não
-- registra é uma função que as CHAMA no corpo: esta conferência para se alguma OUTRA função ou procedimento, em
-- qualquer esquema que não seja de sistema, ainda mencionar um dos três nomes. As três são excluídas da busca pelo
-- OID da assinatura exata (e não pelo nome): uma rotina de outro esquema ou outra sobrecarga com o mesmo nome
-- não escapa da conferência. O texto da definição inclui comentários e literais, então citar o nome também
-- para a migração (falso positivo de propósito: o lado seguro).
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
         'public.read_beauty_onboarding_schedule_v2(uuid)'::regprocedure,
         'public.sync_beauty_onboarding_services(uuid, text, jsonb)'::regprocedure,
         'public.sync_beauty_onboarding_team(uuid, text, jsonb)'::regprocedure
       )
       AND pg_catalog.pg_get_functiondef(p.oid) ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)'
  ) THEN
    RAISE EXCEPTION 'onboarding sem chamador: outra função ou procedimento ainda as menciona; nada foi apagado';
  END IF;
END
$$;

-- (A busca ignora maiúsculas: o PostgreSQL dobra para minúsculas o nome sem aspas, então SYNC_BEAUTY_... chama a mesma função.)
-- Um chamador registrado como TEXTO não aparece no pg_proc: um job do pg_cron guarda o comando em cron.job.command.
-- Quando o esquema cron existe, a mesma conferência vale para os comandos agendados (dinâmico: o esquema pode não
-- existir, e a migração tem de rodar nos dois casos). O pré-voo (passo 34) lista esses jobs antes do push.
DO $$
DECLARE
  v_jobs bigint := 0;
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$SELECT count(*) FROM cron.job
                 WHERE command ~* '(read_beauty_onboarding_schedule_v2|sync_beauty_onboarding_services|sync_beauty_onboarding_team)'$q$
       INTO v_jobs;
    IF v_jobs > 0 THEN
      RAISE EXCEPTION 'onboarding sem chamador: % job(s) do pg_cron ainda as mencionam (cron.job.command); nada foi apagado', v_jobs;
    END IF;
  END IF;
END
$$;

DROP FUNCTION public.read_beauty_onboarding_schedule_v2(uuid);
DROP FUNCTION public.sync_beauty_onboarding_services(uuid, text, jsonb);
DROP FUNCTION public.sync_beauty_onboarding_team(uuid, text, jsonb);

COMMIT;
