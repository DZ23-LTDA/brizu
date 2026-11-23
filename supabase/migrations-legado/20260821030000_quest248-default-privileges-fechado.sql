-- quest248 — objeto novo em `public` nascia aberto para o anônimo
--
-- ISTO É CAUSA RAIZ, NÃO SINTOMA. As quest231, 234, 241, 244 e 247 revogaram, uma
-- a uma, dezenas de concessões a `anon`. Todas elas tratavam o mesmo mecanismo
-- pela ponta errada: a configuração de fábrica do Supabase é
--
--   postgres       | public | FUNCTION | anon=X, authenticated=X, service_role=X
--   supabase_admin | public | FUNCTION | anon=X, authenticated=X, service_role=X
--   postgres       | public | TABLE    | anon=arwdDxtm   (INSERT/SELECT/UPDATE/DELETE/TRUNCATE)
--   postgres       | public | SEQUENCE | anon=rwU        (inclui setval)
--
-- Ou seja: TODA função criada em `public` nasce executável por anônimo, TODA
-- tabela nasce gravável por anônimo e TODA sequência nasce ajustável por
-- anônimo. `postgres` e `supabase_admin` são justamente os papéis que rodam
-- migration. Enquanto isso valer, revogar caso a caso é enxugar gelo: a próxima
-- migration reabre tudo de novo, sem ninguém perceber.
--
-- Foi assim que a quest247 encontrou 27 tabelas com DML para `anon` sem policy
-- nenhuma para `anon`, e é assim que um restore de DR devolve para o anônimo as
-- funções que a produção tinha trancado — o dump carrega
-- `REVOKE ALL ... FROM PUBLIC`, que não desfaz concessão nominal a `anon`.
--
-- Esta migration é a ÚLTIMA do pacote de propósito: ela não muda o
-- comportamento das 20 anteriores, que já foram validadas em ensaio. Ela muda o
-- que acontece da próxima vez.

-- ─────────────────────────────────────────────────────────────────────────────
-- [1] O padrão passa a ser fechado
--
-- `ALTER DEFAULT PRIVILEGES` só afeta objeto NOVO. Nada existente muda aqui —
-- por isso este bloco não pode quebrar RPC nenhuma. O efeito é no futuro:
-- função nova nasce sem `anon`/`authenticated`, e quem precisar concede
-- explicitamente na própria migration que a cria.
--
-- `service_role` FICA: é o papel do backend, não atravessa RLS por acidente e é
-- o que o PostgREST usa para o caminho servidor. Tirá-lo quebraria toda server
-- function na primeira tabela nova.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE _grantor text;
BEGIN
  FOREACH _grantor IN ARRAY ARRAY['postgres','supabase_admin'] LOOP
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated', _grantor);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated', _grantor);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated', _grantor);
    RAISE NOTICE 'quest248: padrao fechado para novos objetos criados por %', _grantor;
  END LOOP;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- [2] Funções de GATILHO não são chamáveis, e não devem parecer chamáveis
--
-- Chamada direta responde `trigger functions can only be called as triggers` —
-- conferido. Então a concessão nunca serviu para nada. Some pelo mesmo motivo
-- pelo qual a quest247 tirou as concessões penduradas: privilégio que não é
-- usado é privilégio esperando uma regra nova aparecer.
--
-- O gatilho continua disparando: o PostgreSQL checa EXECUTE em `CREATE TRIGGER`,
-- não a cada disparo.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE _f record; _n int := 0;
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure AS assinatura
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND pg_get_function_result(p.oid) = 'trigger'
       AND (has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', _f.assinatura);
    _n := _n + 1;
  END LOOP;
  RAISE NOTICE 'quest248: % funcoes de gatilho deixaram de ser chamaveis por anon/authenticated', _n;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- [3] Duas concessões a `anon` que nenhuma policy de `anon` usa
--
-- `eh_cliente_do_usuario` e `shop_is_bookable` são predicados — mas só aparecem
-- em policies cujo `roles` é `{authenticated}`. Nasceram com `anon` pelo padrão
-- do [1], não por decisão.
--
-- As que FICAM com `anon`, e o motivo, para o próximo que passar por aqui:
--   shop_exists, shop_is_not_canceled  -> citadas por policy `{anon}`;
--                                         revogar vira ERRO DURO, não negação
--   is_shop_member, is_shop_owner      -> citadas por policy `{public}`,
--                                         que alcança anon
--   upsert_public_booking_client,
--   book_appointment_any_professional,
--   increment_blog_post_views,
--   lookup_referral_code               -> superfície pública de verdade
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE _f record; _n int := 0;
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure AS assinatura
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('eh_cliente_do_usuario', 'shop_is_bookable')
       AND has_function_privilege('anon', p.oid, 'EXECUTE')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon', _f.assinatura);
    _n := _n + 1;
  END LOOP;
  RAISE NOTICE 'quest248: % predicados deixaram de ser executaveis por anon', _n;
END $$;

COMMENT ON SCHEMA public IS
  'Privilegio padrao FECHADO desde a quest248: funcao, tabela e sequencia novas '
  'NAO nascem acessiveis a anon/authenticated. Quem precisar, concede explicito '
  'na propria migration. Antes disso, todo objeto novo nascia aberto e a '
  'seguranca dependia de alguem lembrar de revogar depois.';

-- ─────────────────────────────────────────────────────────────────────────────
-- [4] SELECT pendurado: 104 tabelas legíveis por `anon` sem policy que o alcance
--
-- A quest247 revogou INSERT/UPDATE/DELETE/TRUNCATE de `anon` em tabela sem
-- policy para `anon`, e deixou o SELECT de fora. Faltou metade: o mesmo padrão
-- vale para leitura, e a lista inclui `shop_secrets`,
-- `professional_calendar_tokens`, `tenant_payment_accounts`, `user_passkeys`,
-- `wa_otp_codes` e `passkey_challenges`.
--
-- Hoje a RLS devolve 0 linhas em todas — não há vazamento. O problema é o
-- mesmo de sempre: o privilégio já está lá esperando a primeira policy
-- permissiva que alguém escrever sem pensar em GRANT.
--
-- Uma policy com role `{public}` ALCANÇA `anon` — `audit_logs` é assim, e por
-- isso fica de fora desta varredura. Confundir `{public}` com "não tem policy
-- para anon" faria este bloco revogar leitura pública legítima; a primeira
-- versão desta contagem errou exatamente nisso e dizia 136 em vez de 104.
--
-- Muda o modo de falha de "0 linhas em silêncio" para `42501`. Para um caminho
-- que hoje já não devolve nada, é melhora: erro aparece, silêncio não.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE _t record; _n int := 0;
BEGIN
  FOR _t IN
    SELECT DISTINCT g.table_name
      FROM information_schema.role_table_grants g
      JOIN pg_class c ON c.relname = g.table_name
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     WHERE g.table_schema = 'public'
       AND g.grantee = 'anon'
       AND g.privilege_type = 'SELECT'
       AND c.relkind = 'r'
       AND c.relrowsecurity
       AND NOT EXISTS (
         SELECT 1 FROM pg_policies p
          WHERE p.schemaname = 'public' AND p.tablename = g.table_name
            AND p.cmd IN ('SELECT','ALL')
            AND ('anon' = ANY(p.roles) OR 'public' = ANY(p.roles))
       )
  LOOP
    EXECUTE format('REVOKE SELECT ON public.%I FROM anon', _t.table_name);
    _n := _n + 1;
  END LOOP;
  RAISE NOTICE 'quest248: leitura anonima revogada em % tabelas sem policy que alcance anon', _n;
END $$;
