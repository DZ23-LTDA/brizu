-- quest247 — qualquer anônimo apagava o log de auditoria da Sofia
--
-- As oito funções `cleanup_*` são tarefas de cron: rodam sozinhas, à noite,
-- para podar dado velho. Todas são `SECURITY DEFINER` — a RLS não as alcança —
-- e todas tinham EXECUTE para `anon`. Com a chave publicável, que viaja no
-- JavaScript de qualquer visitante:
--
--   POST /rest/v1/rpc/cleanup_sofia_audit_log   {"retention_days": 1}
--   -> 200, "1"      (o log tinha 1 linha; ficou com 0)
--
-- `GREATEST(1, ...)` limita a janela a um dia, o que significa que um anônimo
-- apaga TUDO com mais de 24 horas do log de auditoria. É o primeiro movimento de
-- quem acabou de fazer algo e não quer rastro. E as outras sete estão no mesmo
-- lugar: `cleanup_idempotency_records` derruba a proteção contra reprocessar
-- requisição repetida; `cleanup_sales_hint_events` e as `cleanup_sofia_*` podam
-- histórico de relacionamento com cliente.
--
-- Nenhuma delas é chamada pelo navegador. O consumidor é o pg_cron e, quando há
-- gatilho externo, o backend com `service_role`. É só isso que precisa executar.

DO $$
DECLARE _f record;
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure AS assinatura
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND (p.proname LIKE 'cleanup\_%'
            -- Mesma natureza, nome diferente: marca convite vencido como
            -- expirado. É rotina de manutenção, não superfície pública.
            OR p.proname = 'expire_shop_claim_invites')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', _f.assinatura);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role, postgres, supabase_admin', _f.assinatura);
  END LOOP;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Menos privilégio no que já se defende sozinho.
--
-- Estas quatro checam autorização por dentro e devolvem `not_authenticated` ou
-- `forbidden` para quem não é dono — não eram exploráveis. Mas `anon` executá-las
-- não serve para nada: as três primeiras exigem `auth.uid()` e a quarta vincula
-- o cliente ao usuário logado. Deixar a porta destrancada porque a sala está
-- trancada é apostar que a sala continue trancada em toda alteração futura.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE _f record;
BEGIN
  FOR _f IN
    SELECT p.oid::regprocedure AS assinatura
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('get_shop_sensitive_settings', 'list_professionals_admin',
                         'list_services_admin', 'link_current_auth_user_clients')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', _f.assinatura);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', _f.assinatura);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.cleanup_sofia_audit_log(integer) IS
  'Poda do log de auditoria. SO service_role/cron — com EXECUTE para anon, '
  'qualquer visitante apagava o log com retention_days=1 (quest247).';

-- ─────────────────────────────────────────────────────────────────────────────
-- Concessão pendurada: 33 tabelas davam INSERT/UPDATE/DELETE a `anon` sem ter
-- policy nenhuma para `anon`.
--
-- Hoje a RLS barra tudo — conferido por HTTP, com a chave publicável:
--
--   POST /rest/v1/hair_profiles          -> 42501 new row violates RLS
--   POST /rest/v1/shop_onboarding_state  -> 42501 new row violates RLS
--
-- Ou seja: não é buraco aberto, é buraco esperando. No dia em que alguém criar
-- uma policy permissiva de leitura em qualquer uma dessas tabelas — coisa que
-- se faz sem pensar em GRANT — a escrita anônima passa junto, porque o
-- privilégio já estava lá. Foi assim que a quest243 virou a quest244: um
-- privilégio antigo que ninguém revogou encontrou uma regra nova.
--
-- Revogar o que já está negado não pode quebrar caminho que funciona: sem
-- policy, a escrita já falhava. Tabela COM policy para `anon` fica intocada.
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
       AND g.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
       AND c.relkind = 'r'          -- só tabelas; view não tem RLS própria
       AND NOT EXISTS (
         SELECT 1 FROM pg_policies p
          WHERE p.schemaname = 'public' AND p.tablename = g.table_name
            AND 'anon' = ANY(p.roles)
       )
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM anon', _t.table_name);
    _n := _n + 1;
  END LOOP;
  RAISE NOTICE 'quest247: escrita anonima revogada em % tabelas sem policy para anon', _n;
END $$;

-- As seis views de inteligência (`customer_360`, `client_intelligence`,
-- `marketplace_ranking`, ...) davam INSERT/UPDATE/DELETE/TRUNCATE a `anon`.
-- TRUNCATE em view não existe e as seis são `security_invoker`, então a RLS da
-- tabela-base vale para quem chama — não era exploração. Mas view simples é
-- ATUALIZÁVEL por padrão, e o dia em que uma delas perder o `security_invoker`
-- a escrita passa a rodar como DONO, sem RLS nenhuma. Nada escreve por view
-- neste produto.
DO $$
DECLARE _v record; _n int := 0;
BEGIN
  FOR _v IN
    SELECT DISTINCT g.table_name
      FROM information_schema.role_table_grants g
      JOIN pg_class c ON c.relname = g.table_name
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     WHERE g.table_schema = 'public' AND g.grantee = 'anon'
       AND g.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
       AND c.relkind = 'v'
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM anon', _v.table_name);
    _n := _n + 1;
  END LOOP;
  RAISE NOTICE 'quest247: escrita anonima revogada em % views', _n;
END $$;
