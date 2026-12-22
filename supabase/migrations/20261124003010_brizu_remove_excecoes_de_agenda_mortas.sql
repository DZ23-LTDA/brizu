-- R52: remove professional_schedule_exceptions, resto morto com escrita exposta.
--
-- Nada no app nem nas edge functions lê ou grava a tabela: a disponibilidade
-- (src/lib/availability.server.ts) lê só barber_schedule_blocks, e a folga do
-- profissional na agenda é um bloqueio ali. Mesmo assim, quem estava logado
-- podia gravar nela, pela política "pse: owner write", pelo GRANT da tabela e
-- pelas duas funções SECURITY DEFINER com EXECUTE para authenticated. A prova
-- de que nada no banco depende dela (nenhuma view, gatilho, FK para ela, job do
-- cron nem publicação; só as duas funções abaixo a citam e ninguém as chama)
-- está no commit e no teste tests/sql/excecoes-de-agenda-removidas.sh.
--
-- Sai: a tabela (com as políticas "pse: members read" e "pse: owner write",
-- o RLS, o GRANT para authenticated e service_role, o PK, o UNIQUE
-- (professional_id, exception_date), o índice por loja e as duas FKs) e as
-- funções dz23_upsert_professional_exception e
-- dz23_delete_professional_exception, com os grants e o COMMENT.
--
-- Dado de dona: com qualquer linha na tabela, a migração PARA (não apaga em
-- silêncio). O passo 30 do pré-voo reprova antes do push nesse caso; olhe as
-- linhas com a dona e exporte antes de seguir.
-- Rollback: docs/deploy/rollback/20261124003010-recria-excecoes-de-agenda.sql
BEGIN;

DO $guarda$
DECLARE
  v_linhas bigint;
BEGIN
  IF to_regclass('public.professional_schedule_exceptions') IS NULL THEN
    RETURN;
  END IF;
  -- trava antes de contar: nenhuma linha entra entre a contagem e o DROP
  EXECUTE 'LOCK TABLE public.professional_schedule_exceptions IN ACCESS EXCLUSIVE MODE';
  EXECUTE 'SELECT count(*) FROM public.professional_schedule_exceptions' INTO v_linhas;
  IF v_linhas > 0 THEN
    RAISE EXCEPTION 'R52: professional_schedule_exceptions tem % linha(s); olhe com a dona e exporte antes de remover (passo 30 do pré-voo)',
      v_linhas;
  END IF;
  -- as políticas saem por nome, com a tabela ainda de pé (DROP POLICY numa
  -- tabela que não existe dá erro mesmo com IF EXISTS): o DROP TABLE as levaria
  -- junto, mas a paridade de políticas do test-db-local só conta DROP POLICY
  DROP POLICY IF EXISTS "pse: members read" ON public.professional_schedule_exceptions;
  DROP POLICY IF EXISTS "pse: owner write" ON public.professional_schedule_exceptions;
END $guarda$;

DROP FUNCTION IF EXISTS public.dz23_delete_professional_exception(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.dz23_upsert_professional_exception(
  uuid, uuid, date, text, time without time zone, time without time zone, text);
-- sem CASCADE: se algo ainda dependesse da tabela, o DROP falharia aqui
DROP TABLE IF EXISTS public.professional_schedule_exceptions;

DO $prova$
BEGIN
  IF to_regclass('public.professional_schedule_exceptions') IS NOT NULL
     OR to_regprocedure('public.dz23_delete_professional_exception(uuid, uuid, uuid)') IS NOT NULL
     OR to_regprocedure('public.dz23_upsert_professional_exception(uuid, uuid, date, text, time without time zone, time without time zone, text)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'professional_schedule_exceptions')
  THEN
    RAISE EXCEPTION 'R52: sobrou objeto de professional_schedule_exceptions';
  END IF;
END $prova$;

COMMIT;
