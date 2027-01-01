-- Limpeza (R026/F20): sai o caminho de onboarding "sync_beauty_onboarding_schedule" (v1 e v2) que NINGUÉM chama.
-- Prova de que nada usa (a migração repete a parte do banco ao rodar): nenhuma tela, função do servidor, teste,
-- script, doc ou Edge Function referencia as duas (só a definição, os GRANTs, o roteiro de ACL do corte e o
-- types.ts gerado); a v2 só chama a v1; nenhum gatilho, view ou outra função depende delas (pg_depend). Elas
-- escondiam uma SEGUNDA regra de horário (abertura menor que fechamento) que recusa fechar depois da meia-noite.
-- Os gatilhos beauty_schedule_* de business_hours/shops continuam: eles só serializam escritas, não dependem
-- destas funções.
-- Esta migração faz a conferência e PARA se algo ainda depender das funções. Rollback (recria as duas, com os
-- mesmos GRANTs): docs/deploy/rollback/20261124003050-recria-sync-beauty-onboarding-schedule.sql.
BEGIN;

-- O DROP sem CASCADE já para se um gatilho, uma view ou uma política depender das funções. O que o catálogo não
-- registra é uma função que as CHAMA no corpo (a v2 chama a v1): esta conferência para se alguma OUTRA função
-- (função ou procedimento, em qualquer esquema que não seja de sistema) ainda as mencionar.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT LIKE 'pg\_%'
       AND n.nspname <> 'information_schema'
       AND p.prokind IN ('f', 'p')
       AND p.proname NOT IN ('sync_beauty_onboarding_schedule', 'sync_beauty_onboarding_schedule_v2')
       AND pg_catalog.pg_get_functiondef(p.oid) ~ 'sync_beauty_onboarding_schedule'
  ) THEN
    RAISE EXCEPTION 'sync_beauty_onboarding_schedule: outra função ou procedimento ainda as menciona; nada foi apagado';
  END IF;
END
$$;

DROP FUNCTION public.sync_beauty_onboarding_schedule_v2(uuid, text, jsonb);
DROP FUNCTION public.sync_beauty_onboarding_schedule(uuid, text, jsonb);

COMMIT;
