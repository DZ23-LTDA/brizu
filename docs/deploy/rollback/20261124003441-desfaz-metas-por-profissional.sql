-- Rollback da 20261124003441 (metas por profissional). Volte o app ANTES: "Metas da equipe" e o painel do profissional
-- chamam estas rotinas. As metas definidas e o registro de quem mudou SÃO APAGADOS: guarde antes, se precisar:
--   \copy private.metas_dos_profissionais to 'metas.csv' csv header
-- Atendimentos, comissões e o livro não mudam. Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou
-- volte o commit.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_metas_da_equipe(uuid, date);
DROP FUNCTION IF EXISTS public.brizu_minha_meta(uuid);
DROP FUNCTION IF EXISTS public.brizu_definir_meta(uuid, uuid, date, integer, integer);
DROP FUNCTION IF EXISTS public.brizu_repetir_metas(uuid, date);
DROP FUNCTION IF EXISTS private.brizu_exigir_metas_abertas(uuid, date);
DROP FUNCTION IF EXISTS private.brizu_bloqueio_das_metas(uuid, date);
DROP FUNCTION IF EXISTS private.brizu_realizado_no_mes(uuid, date, uuid);
DROP FUNCTION IF EXISTS private.brizu_meta_vigente(uuid, date, text);
DROP TABLE IF EXISTS private.metas_dos_profissionais;

-- sem isto, o próximo push acha que a migração já está aplicada
DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003441';
  END IF;
END $$;

COMMIT;
