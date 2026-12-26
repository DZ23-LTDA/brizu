-- Remove do banco LOCAL o que tests/e2e/fixtures/plataforma-super-admin.sql criou
-- e o que o e2e da plataforma gerou para esse usuário: o usuário de teste
-- (e2500000-…-d1, e-mail e2e-plataforma@teste.invalid), o papel super_admin, o
-- fator TOTP e as sessões. Numa transação só. Roda no fim de toda execução (também
-- se o teste falhar) e é a saída quando uma execução interrompida deixou sobra.
-- Só mexe nesse usuário: o e-mail tem de bater com o ID fixo.
\set ON_ERROR_STOP 1
BEGIN;
DO $remover$
DECLARE
  v_id uuid := 'e2500000-0000-4000-8000-0000000000d1';
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_id AND email = 'e2e-plataforma@teste.invalid') THEN
    RAISE NOTICE 'nada do e2e da plataforma no banco';
    RETURN;
  END IF;
  DELETE FROM auth.mfa_factors WHERE user_id = v_id;
  DELETE FROM public.user_roles WHERE user_id = v_id;
  DELETE FROM auth.users WHERE id = v_id AND email = 'e2e-plataforma@teste.invalid';
  RAISE NOTICE 'e2e da plataforma removido do banco local';
END $remover$;
COMMIT;
