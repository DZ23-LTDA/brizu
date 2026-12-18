-- =============================================================================
-- BRIZU — TABELAS INTERNAS: SÓ O SERVIDOR ACESSA
--
-- Conferido em 2026-11-23 nas permissões exatas do arquivo de backup da produção
-- (ACLs do pg_dump; NÃO num banco restaurado, que infla acessos). A produção já
-- estava bem fechada (visitante só lê 21 vitrines públicas; ninguém do navegador
-- tem TRUNCATE), mas estas 17 tabelas internas continuavam com SELECT/INSERT/
-- UPDATE/DELETE para usuários logados. A migração legada
-- 20261009170000_shared_security_advisor_hardening pretendia revogar 15 delas; as
-- outras 2 (evolution_instance_operation_leases e whatsapp_delivery_outbox) estão
-- na mesma situação e o app não as usa direto (só funções do servidor).
--
-- Não era explorável: RLS ligado e nenhuma política para o navegador = o banco
-- nega tudo. Faltava a segunda camada, aplicada aqui. Tolera tabela ausente.
-- =============================================================================

DO $$
DECLARE
  table_name text;
  table_oid regclass;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'beauty_schedule_write_guard',
    'beauty_services_write_guard',
    'beauty_team_write_guard',
    'blog_generation_runs',
    'evolution_instances',
    'google_busy_intervals',
    'google_calendar_connections',
    'google_connect_invites',
    'idempotency_keys',
    'passkey_challenges',
    'rate_limit_buckets',
    'sofia_dispatch_outbox',
    'tenant_credentials',
    'wa_otp_codes',
    'webhook_events',
    'evolution_instance_operation_leases',
    'whatsapp_delivery_outbox'
  ] LOOP
    table_oid := to_regclass('public.' || table_name);
    IF table_oid IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated', table_oid);
  END LOOP;
END $$;

-- conferência: nenhum papel do navegador pode ler ou gravar nessas tabelas
DO $$
DECLARE
  table_name text;
  table_oid regclass;
  role_name text;
  privilege_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'beauty_schedule_write_guard', 'beauty_services_write_guard', 'beauty_team_write_guard',
    'blog_generation_runs', 'evolution_instances', 'google_busy_intervals',
    'google_calendar_connections', 'google_connect_invites', 'idempotency_keys',
    'passkey_challenges', 'rate_limit_buckets', 'sofia_dispatch_outbox',
    'tenant_credentials', 'wa_otp_codes', 'webhook_events',
    'evolution_instance_operation_leases', 'whatsapp_delivery_outbox'
  ] LOOP
    table_oid := to_regclass('public.' || table_name);
    IF table_oid IS NULL THEN
      CONTINUE;
    END IF;
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege(role_name, table_oid, privilege_name) THEN
          RAISE EXCEPTION 'brizu_tabelas_internas: % ainda tem % em %', role_name, privilege_name, table_oid;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;
