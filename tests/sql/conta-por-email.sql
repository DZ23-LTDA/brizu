-- public.brizu_conta_por_email (20261124003152): "esse e-mail já tem conta?" numa leitura.
--   * acha a conta pelo e-mail com maiúsculas e espaços (os dois lados normalizados);
--   * conta apagada não conta; e-mail vazio ou inexistente dá NULL;
--   * e-mail com duas linhas (conta comum e SSO): volta a COMUM (duas comuns não existem: o Auth tem índice único);
--   * conta SSO sozinha também é conta (diferente da função das passkeys);
--   * só service_role executa (anon e authenticated não).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_comum constant uuid := gen_random_uuid();
  v_sso constant uuid := gen_random_uuid();
  v_so_sso constant uuid := gen_random_uuid();
  v_apagada constant uuid := gen_random_uuid();
  v_antiga constant uuid := gen_random_uuid();
  v_sufixo constant text := replace(gen_random_uuid()::text, '-', '');
  v_id uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  -- o mesmo e-mail em duas linhas: SSO (mais antiga) e comum (mais nova): a comum vence
  INSERT INTO auth.users (id, email, is_sso_user, created_at)
  VALUES (v_sso, 'dupla-' || v_sufixo || '@teste.invalid', true, now() - interval '10 days'),
         (v_comum, 'dupla-' || v_sufixo || '@teste.invalid', false, now() - interval '1 day');
  -- só SSO
  INSERT INTO auth.users (id, email, is_sso_user) VALUES (v_so_sso, 'sso-' || v_sufixo || '@teste.invalid', true);
  -- apagada
  INSERT INTO auth.users (id, email, deleted_at) VALUES (v_apagada, 'apagada-' || v_sufixo || '@teste.invalid', now());
  -- caixa alta e espaços: a conta é gravada em minúsculas pelo Auth; a função tolera o resto
  INSERT INTO auth.users (id, email) VALUES (v_antiga, 'maiusculas-' || v_sufixo || '@teste.invalid');
  SET LOCAL session_replication_role = origin;

  IF public.brizu_conta_por_email('dupla-' || v_sufixo || '@teste.invalid') IS DISTINCT FROM v_comum THEN
    RAISE EXCEPTION 'com conta comum e SSO no mesmo e-mail deveria voltar a COMUM';
  END IF;
  IF public.brizu_conta_por_email('  MAIUSCULAS-' || upper(v_sufixo) || '@TESTE.INVALID  ') IS DISTINCT FROM v_antiga THEN
    RAISE EXCEPTION 'e-mail com maiúsculas e espaços deveria achar a conta';
  END IF;
  IF public.brizu_conta_por_email('sso-' || v_sufixo || '@teste.invalid') IS DISTINCT FROM v_so_sso THEN
    RAISE EXCEPTION 'conta só SSO também é conta';
  END IF;
  IF public.brizu_conta_por_email('apagada-' || v_sufixo || '@teste.invalid') IS NOT NULL THEN
    RAISE EXCEPTION 'conta apagada não conta';
  END IF;
  IF public.brizu_conta_por_email('nao-existe-' || v_sufixo || '@teste.invalid') IS NOT NULL
     OR public.brizu_conta_por_email('') IS NOT NULL
     OR public.brizu_conta_por_email('   ') IS NOT NULL
     OR public.brizu_conta_por_email(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'e-mail inexistente ou vazio deveria dar NULL';
  END IF;
  -- permissões
  IF has_function_privilege('anon', 'public.brizu_conta_por_email(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_conta_por_email(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_conta_por_email(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'só service_role deveria executar brizu_conta_por_email';
  END IF;
  -- anon de verdade não executa
  BEGIN
    SET LOCAL ROLE anon;
    v_id := public.brizu_conta_por_email('dupla-' || v_sufixo || '@teste.invalid');
    RESET ROLE;
    RAISE EXCEPTION 'anon não deveria executar brizu_conta_por_email';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

ROLLBACK;
