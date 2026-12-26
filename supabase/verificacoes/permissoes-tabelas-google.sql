-- Verificação: o servidor (service_role) lê e grava as tabelas novas do
-- Google; o app do navegador (anon/authenticated) não enxerga nada.
-- Termina com ERRO se faltar permissão. Desfaz tudo.
BEGIN;
DO $t$
DECLARE
  t text;
  v_faltando text[] := '{}';
BEGIN
  FOREACH t IN ARRAY array['client_google_contacts','google_oauth_tentativas','google_envios_em_voo'] LOOP
    IF NOT has_table_privilege('service_role', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      v_faltando := array_append(v_faltando, 'service_role sem acesso a ' || t);
    END IF;
    IF has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      v_faltando := array_append(v_faltando, 'navegador enxerga ' || t);
    END IF;
  END LOOP;
  -- funções do Google: só o servidor executa; o navegador nunca
  FOR t IN
    SELECT p.oid::regprocedure::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (p.proname LIKE 'brizu_%google%' OR p.proname LIKE 'brizu_%contato%'
            OR p.proname LIKE 'brizu_%envio%')
  LOOP
    IF NOT has_function_privilege('service_role', t, 'EXECUTE') THEN
      v_faltando := array_append(v_faltando, 'service_role sem EXECUTE em ' || t);
    END IF;
    IF has_function_privilege('anon', t, 'EXECUTE')
       OR has_function_privilege('authenticated', t, 'EXECUTE') THEN
      v_faltando := array_append(v_faltando, 'navegador executa ' || t);
    END IF;
  END LOOP;
  IF cardinality(v_faltando) > 0 THEN
    RAISE EXCEPTION 'FALHOU: %', array_to_string(v_faltando, '; ');
  END IF;
END $t$;
-- Exercita de verdade como service_role (as mesmas operações do processador).
SET LOCAL ROLE service_role;
SELECT count(*) AS vinculos_visiveis FROM public.client_google_contacts;
UPDATE public.client_google_contacts SET etag = etag WHERE false;
DELETE FROM public.client_google_contacts WHERE false;
SELECT count(*) AS tentativas_visiveis FROM public.google_oauth_tentativas;
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'permissoes das tabelas do Google: OK'; END $$;
ROLLBACK;
