-- Migration 241: mais 14 funcoes SECURITY DEFINER chamaveis por `anon` sem
-- nenhuma checagem de autorizacao.
--
-- A quest231/232 fechou as que a auditoria anterior tinha encontrado. Uma
-- varredura completa do catalogo achou outras 14 com o mesmo padrao: parametro
-- identificador de tenant vindo do chamador, corpo SECURITY DEFINER (RLS
-- ignorada por definicao) e EXECUTE concedido a `anon`.
--
-- PROVADO no ensaio de cutover (producao restaurada + as 13 migrations), como
-- anon, com auth.uid() NULL:
--
--   seed_default_business_hours('<loja B>')  -> business_hours da loja B: 0 -> 7
--   ensure_shop_defaults('<loja B>')         -> criou servicos e profissionais
--                                               e ligou needs_owner_review
--   sofia_log_action('<loja B>', ...)        -> inseriu linha em sofia_actions
--   suggest_alternative_professionals(...)   -> devolveu 1 profissional da loja B
--   get_outbox_stats('<loja B>')             -> devolveu pending=7
--
-- Ou seja: um visitante sem conta escrevia dentro de outro tenant.
--
-- COMO O APP REALMENTE CHAMA CADA UMA (verificado no codigo):
--   supabaseAdmin (service_role): sofia_log_action, sofia_log_appointment_action,
--     increment_sync_version, apply_consumption_for_appointment,
--     mark_opportunity_status, redeem_reward_safe, redeem_shop_claim_invite,
--     suggest_alternative_professionals
--   context.supabase (usuario logado, membro): seed_default_business_hours,
--     consume_package_session
--   sem nenhum chamador: link_clients_to_auth_user, ensure_shop_defaults,
--     get_outbox_stats, get_effective_plan
--
-- Nenhuma delas e chamada por `anon`. A correcao primaria e menor privilegio:
-- tirar o EXECUTE de anon/PUBLIC. Onde um usuario logado qualquer ainda poderia
-- abusar (as duas que membro chama), entra tambem a checagem de membership.

-- ============================================================
-- [A] EXECUTE: so quem realmente chama
-- ============================================================
DO $$
DECLARE
  r record;
  -- funcoes que so o backend chama: nem anon nem authenticated precisam
  somente_backend text[] := ARRAY[
    'link_clients_to_auth_user',
    'sofia_log_action',
    'sofia_log_appointment_action',
    'increment_sync_version',
    'apply_consumption_for_appointment',
    'mark_opportunity_status',
    'redeem_reward_safe',
    'redeem_shop_claim_invite',
    'suggest_alternative_professionals',
    'get_outbox_stats',
    'get_effective_plan'
  ];
  -- funcoes que um MEMBRO logado chama pelo painel
  membro_logado text[] := ARRAY[
    'seed_default_business_hours',
    'ensure_shop_defaults',
    'consume_package_session'
  ];
BEGIN
  FOR r IN
    SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = ANY (somente_backend || membro_logado)
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC, anon', r.proname, r.args);
    IF r.proname = ANY (somente_backend) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM authenticated', r.proname, r.args);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role', r.proname, r.args);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated, service_role', r.proname, r.args);
    END IF;
  END LOOP;
END $$;

-- ============================================================
-- [B] Guarda de membership nas que o usuario logado ainda chama
-- ============================================================
-- Menor privilegio sozinho nao basta aqui: qualquer conta logada poderia passar
-- o _shop_id de outra loja. Mesmo preambulo da quest232.
--
-- A conexao administrativa (supabase_admin / postgres) passa, como ja acontece
-- na quest235. Nao e afrouxamento: supabase_admin e superusuario e contorna
-- qualquer policy de qualquer jeito. O que a excecao evita e quebrar migracao,
-- seed e manutencao — descoberto ao montar o fixture de E2E, onde
-- seed_default_business_hours recusou o proprio superusuario.
DO $$
DECLARE
  r record;
  src text;
  pos int;
  guard text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('seed_default_business_hours','ensure_shop_defaults')
       AND pg_get_functiondef(p.oid) NOT ILIKE '%DZ23 TENANT AUTHZ (migration 241)%'
       AND p.prokind = 'f'
  LOOP
    src := pg_get_functiondef(r.oid);
    -- so faz sentido em plpgsql com BEGIN no corpo
    CONTINUE WHEN src NOT ILIKE '%LANGUAGE plpgsql%';

    guard := E'\n-- DZ23 TENANT AUTHZ (migration 241) --\n'
          || E'IF coalesce(auth.role(), '''') <> ''service_role''\n'
          || E'   AND current_user NOT IN (''service_role'', ''supabase_admin'', ''postgres'')\n'
          || E'   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN\n'
          || E'  RAISE EXCEPTION ''forbidden: caller is not a member of shop %'', _shop_id USING ERRCODE = ''42501'';\n'
          || E'END IF;\n';

    pos := position('AS $function$' in src) + length('AS $function$');
    pos := pos + coalesce((SELECT p FROM (SELECT position(E'\nbegin\n' in lower(substr(src, pos))) AS p) s WHERE p > 0), 0);
    IF pos <= length('AS $function$') THEN
      RAISE NOTICE 'quest241: nao achei BEGIN em %, pulando', r.proname;
      CONTINUE;
    END IF;
    pos := pos + length(E'\nbegin\n') - 1;

    EXECUTE substr(src, 1, pos) || guard || substr(src, pos + 1);
    RAISE NOTICE 'quest241: guarda de tenant injetada em %', r.proname;
  END LOOP;
END $$;

-- consume_package_session recebe _client_package_id, nao _shop_id: a checagem
-- tem de subir do pacote para a loja. Fica com o grant restrito a authenticated
-- (item A) e com a checagem explicita aqui.
DO $$
DECLARE
  src text; pos int; guard text; oid_ oid; args text;
BEGIN
  SELECT p.oid, pg_get_function_identity_arguments(p.oid) INTO oid_, args
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='consume_package_session' LIMIT 1;
  IF oid_ IS NULL THEN RETURN; END IF;
  src := pg_get_functiondef(oid_);
  IF src ILIKE '%DZ23 TENANT AUTHZ (migration 241)%' THEN RETURN; END IF;
  IF src NOT ILIKE '%LANGUAGE plpgsql%' THEN RETURN; END IF;

  guard := E'\n-- DZ23 TENANT AUTHZ (migration 241) --\n'
        || E'IF coalesce(auth.role(), '''') <> ''service_role''\n'
        || E'   AND current_user NOT IN (''service_role'', ''supabase_admin'', ''postgres'')\n'
        || E'   AND NOT EXISTS (\n'
        || E'     SELECT 1 FROM public.client_packages cp\n'
        || E'      WHERE cp.id = _client_package_id\n'
        || E'        AND auth.uid() IS NOT NULL\n'
        || E'        AND public.is_shop_member(cp.shop_id, auth.uid())\n'
        || E'   ) THEN\n'
        || E'  RAISE EXCEPTION ''forbidden'' USING ERRCODE = ''42501'';\n'
        || E'END IF;\n';

  pos := position('AS $function$' in src) + length('AS $function$');
  pos := pos + coalesce((SELECT p FROM (SELECT position(E'\nbegin\n' in lower(substr(src, pos))) AS p) s WHERE p > 0), 0);
  IF pos <= length('AS $function$') THEN RETURN; END IF;
  pos := pos + length(E'\nbegin\n') - 1;
  EXECUTE substr(src, 1, pos) || guard || substr(src, pos + 1);
  RAISE NOTICE 'quest241: guarda de tenant injetada em consume_package_session';
END $$;

-- ============================================================
-- [C] link_clients_to_auth_user: nunca aceitar user_id de terceiro
-- ============================================================
-- Mesmo restrita a service_role, a funcao vincula um registro de cliente a um
-- uid arbitrario so por email/telefone. Passa a exigir que o uid seja o do
-- proprio chamador quando houver sessao; o backend (sem sessao) segue podendo
-- vincular explicitamente, que e o fluxo de pos-login.
DO $$
DECLARE src text; pos int; guard text; oid_ oid;
BEGIN
  SELECT p.oid INTO oid_ FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='link_clients_to_auth_user' LIMIT 1;
  IF oid_ IS NULL THEN RETURN; END IF;
  src := pg_get_functiondef(oid_);
  IF src ILIKE '%DZ23 SELF-LINK GUARD (migration 241)%' THEN RETURN; END IF;
  IF src NOT ILIKE '%LANGUAGE plpgsql%' THEN RETURN; END IF;

  guard := E'\n-- DZ23 SELF-LINK GUARD (migration 241) --\n'
        || E'IF auth.uid() IS NOT NULL AND _user_id IS DISTINCT FROM auth.uid() THEN\n'
        || E'  RAISE EXCEPTION ''forbidden: only the caller can be linked'' USING ERRCODE = ''42501'';\n'
        || E'END IF;\n';

  pos := position('AS $function$' in src) + length('AS $function$');
  pos := pos + coalesce((SELECT p FROM (SELECT position(E'\nbegin\n' in lower(substr(src, pos))) AS p) s WHERE p > 0), 0);
  IF pos <= length('AS $function$') THEN RETURN; END IF;
  pos := pos + length(E'\nbegin\n') - 1;
  EXECUTE substr(src, 1, pos) || guard || substr(src, pos + 1);
  RAISE NOTICE 'quest241: guarda de auto-vinculo injetada em link_clients_to_auth_user';
END $$;

-- ============================================================
-- [D] Grants de tabela para `anon`: tirar o que a RLS nem usa
-- ============================================================
-- `anon` tinha ALL PRIVILEGES em praticamente todas as tabelas. TRUNCATE e o
-- unico privilegio de escrita que a RLS NAO filtra — apagaria a tabela inteira,
-- inclusive tabelas que o anon nem consegue ler. Nao e alcancavel pela API de
-- dados (PostgREST nao emite TRUNCATE), mas conceder e um footgun sem
-- contrapartida.
--
-- INSERT/UPDATE/DELETE ficam revogados apenas onde NAO existe policy de anon
-- para aquele comando — nesses casos o grant nunca teve efeito, porque a RLS ja
-- negava. Onde existe policy (marketplace_analytics, marketplace_leads,
-- demo_requests e afins), o grant permanece e nada muda.
DO $$
DECLARE t record; _cmd text;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM anon', t.relname);

    FOREACH _cmd IN ARRAY ARRAY['INSERT','UPDATE','DELETE'] LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies p
         WHERE p.schemaname = 'public' AND p.tablename = t.relname
           AND (p.cmd = _cmd OR p.cmd = 'ALL')
           AND ('anon' = ANY (p.roles) OR 'public' = ANY (p.roles))
      ) THEN
        EXECUTE format('REVOKE %s ON public.%I FROM anon', _cmd, t.relname);
      END IF;
    END LOOP;
  END LOOP;
END $$;
