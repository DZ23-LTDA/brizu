-- Verificação: o servidor (service_role) lê e grava as tabelas novas do
-- Google; o app do navegador (anon/authenticated) não enxerga nada.
-- Termina com ERRO se faltar permissão. Desfaz tudo.
BEGIN;
DO $t$
DECLARE
  t text;
  v_faltando text[] := '{}';
  v_da_tela constant text[] := ARRAY['public.brizu_contato_das_minhas_lojas()', 'public.brizu_google_sem_acesso(uuid)',
    'public.brizu_desligar_google_sem_acesso(uuid,uuid)',
    -- leitura de contato da lista de clientes (20261124003661): a tela chama com a sessão da pessoa e cada uma
    -- confere por dentro quem pede (is_shop_staff; a própria ficha) e recusa auth.uid() nulo
    'public.brizu_contatos_das_fichas(uuid,uuid[])', 'public.brizu_meu_contato()'];
BEGIN
  FOREACH t IN ARRAY array['client_google_contacts','google_oauth_tentativas','google_envios_em_voo'] LOOP
    -- uma por uma: com a lista junta, bastaria UMA permissão para passar
    IF NOT (has_table_privilege('service_role', 'public.' || t, 'SELECT') AND has_table_privilege('service_role', 'public.' || t, 'INSERT')
       AND has_table_privilege('service_role', 'public.' || t, 'UPDATE') AND has_table_privilege('service_role', 'public.' || t, 'DELETE')) THEN
      v_faltando := array_append(v_faltando, 'service_role sem acesso a ' || t);
    END IF;
    IF has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')
       -- permissão dada só em uma coluna não aparece na conferência da tabela
       OR has_any_column_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE')
       OR has_any_column_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE') THEN
      v_faltando := array_append(v_faltando, 'navegador enxerga ' || t);
    END IF;
  END LOOP;
  -- as que a tela chama com a sessão da pessoa, e que conferem por dentro quem pede (20261124003376 e 20261124003390):
  -- quem entrou executa; quem não entrou, nunca
  FOREACH t IN ARRAY v_da_tela LOOP
    IF NOT has_function_privilege('authenticated', t, 'EXECUTE') THEN
      v_faltando := array_append(v_faltando, 'a tela não executa ' || t);
    END IF;
    IF has_function_privilege('anon', t, 'EXECUTE') THEN
      v_faltando := array_append(v_faltando, 'quem não entrou executa ' || t);
    END IF;
  END LOOP;
  -- as outras funções do Google: só o servidor executa; o navegador nunca
  FOR t IN
    SELECT p.oid::regprocedure::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (p.proname LIKE 'brizu_%google%' OR p.proname LIKE 'brizu_%contato%'
            OR p.proname LIKE 'brizu_%envio%')
       AND p.oid <> ALL (v_da_tela::regprocedure[]::oid[])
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
