-- O navegador perde a escrita que nenhuma tela usa, e o cupom deixa de aceitar o uso escolhido por quem grava
-- (auditoria de 25/12: complemento das tabelas sem uso, A11, A12, A15 e A17).
--
-- Antes: o papel authenticated tinha INSERT, UPDATE e DELETE em quase toda tabela, e em 39 delas uma política deixava
-- gravar sem que tela nenhuma gravasse. Quem chamasse a API direto podia, por exemplo: criar um pedido de posse já
-- VERIFIED (pre_registration_claim_requests), registrar cobrança Pix, lançar no livro financeiro, trocar a configuração
-- da Sofia, apagar setores e etiquetas do atendimento e forjar o registro de auditoria da Sofia.
-- Levantamento (src, funções com o papel de quem chama, visões, políticas de outras tabelas e realtime): nenhuma tela
-- grava nestas tabelas com a sessão da pessoa; quem grava é o servidor (service_role) ou função SECURITY DEFINER.
-- Agora:
--   * 35 tabelas que a sessão da pessoa também não LÊ: fechadas por completo, como as da 20261124003159 (nenhum
--     privilégio de PUBLIC, anon e authenticated, nenhuma política, RLS ligada);
--   * 6 que a sessão ainda lê (planos, integrações, início, ações da Sofia, Pix e assinatura): só SELECT, com a política
--     de leitura de antes;
--   * 12 em que só o privilégio sobrava (a RLS já barrava): sai o privilégio de escrita, a leitura não muda;
--   * cupom criado pela API nasce com zero uso.
-- Ficam com outras migrações: outbox_events, domain_events e dead_letter_events (20261124003332); pacote vendido
-- (20261124003157: só pela rotina de venda).
-- Tabela nova com escrita aberta reprova em tests/sql/escrita-direta-permitida.sql.
-- Rollback: docs/deploy/rollback/20261124003371-desfaz-escrita-sem-uso-fechada.sql (reabre tudo).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── fechadas por completo, e as políticas de escrita das que só se leem ─────
DROP POLICY "platform admins manage activation recipients" ON public.activation_campaign_recipients;
DROP POLICY "platform admins manage activation campaigns" ON public.activation_campaigns;
DROP POLICY "users delete own holds" ON public.appointment_holds;
DROP POLICY "users see own holds" ON public.appointment_holds;
DROP POLICY "automations members read" ON public.automations;
DROP POLICY "automations owners write" ON public.automations;
DROP POLICY dz23_write_gate ON public.automations;
DROP POLICY "Admins manage post-tags" ON public.blog_post_tags;
DROP POLICY "Post-tags are public" ON public.blog_post_tags;
DROP POLICY "Admins manage tags" ON public.blog_tags;
DROP POLICY "Tags are public" ON public.blog_tags;
DROP POLICY calendar_busy_blocks_read ON public.calendar_busy_blocks;
DROP POLICY "campaigns members read" ON public.campaigns;
DROP POLICY "campaigns owners write" ON public.campaigns;
DROP POLICY dz23_write_gate ON public.campaigns;
DROP POLICY dz23_write_gate ON public.conversation_tags;
DROP POLICY tags_member_all ON public.conversation_tags;
DROP POLICY "Admins manage demos" ON public.demo_requests;
DROP POLICY "Admins read demos" ON public.demo_requests;
DROP POLICY "Anyone can request demo" ON public.demo_requests;
DROP POLICY "Auth can request demo" ON public.demo_requests;
DROP POLICY device_tokens_delete_own ON public.device_tokens;
DROP POLICY device_tokens_select_own ON public.device_tokens;
DROP POLICY dz23_write_gate ON public.financial_ledger_entries;
DROP POLICY "ledger: primary owner insert" ON public.financial_ledger_entries;
DROP POLICY "ledger: primary owner read" ON public.financial_ledger_entries;
DROP POLICY idem_insert_tenant ON public.idempotency_records;
DROP POLICY idem_select_tenant ON public.idempotency_records;
DROP POLICY ip_primary_owner_only ON public.integration_providers;
DROP POLICY "provider_events: primary owner read" ON public.payment_provider_events;
DROP POLICY "refunds: primary owner insert" ON public.payment_refunds;
DROP POLICY "refunds: primary owner read" ON public.payment_refunds;
DROP POLICY "settlements: primary owner read" ON public.payment_settlements;
DROP POLICY "plan_entitlements: super_admin administra" ON public.plan_entitlements;
DROP POLICY "super_admin insert health checks" ON public.platform_health_checks;
DROP POLICY "super_admin read health checks" ON public.platform_health_checks;
DROP POLICY "super_admin manages platform settings" ON public.platform_settings;
DROP POLICY "platform admins manage pre registrations" ON public.pre_registered_businesses;
DROP POLICY "platform admins manage prereg invites" ON public.pre_registration_claim_invites;
DROP POLICY "platform admins manage catalog claims" ON public.pre_registration_claim_requests;
DROP POLICY "requesters create own catalog claims" ON public.pre_registration_claim_requests;
DROP POLICY "requesters read own catalog claims" ON public.pre_registration_claim_requests;
DROP POLICY pct_modify_owner_only ON public.professional_calendar_tokens;
DROP POLICY pct_select_owner_only ON public.professional_calendar_tokens;
DROP POLICY "prs: members read" ON public.professional_regular_schedule;
DROP POLICY "prs: owner write" ON public.professional_regular_schedule;
DROP POLICY psc_anon_global_select ON public.public_services_cache;
DROP POLICY psc_member_select ON public.public_services_cache;
DROP POLICY psc_service_delete ON public.public_services_cache;
DROP POLICY psc_service_insert ON public.public_services_cache;
DROP POLICY psc_service_update ON public.public_services_cache;
DROP POLICY push_subs_owner_delete ON public.push_subscriptions;
DROP POLICY push_subs_owner_insert ON public.push_subscriptions;
DROP POLICY push_subs_owner_select ON public.push_subscriptions;
DROP POLICY push_subs_owner_update ON public.push_subscriptions;
DROP POLICY shop_claim_invites_admin_all ON public.shop_claim_invites;
DROP POLICY "beauty segments owner delete" ON public.shop_onboarding_state;
DROP POLICY "sos: primary owner write" ON public.shop_onboarding_state;
DROP POLICY "Anyone can view portfolio" ON public.shop_portfolio;
DROP POLICY "Shop members manage portfolio" ON public.shop_portfolio;
DROP POLICY dz23_write_gate ON public.shop_portfolio;
DROP POLICY "Shop primary owner manages own secrets" ON public.shop_secrets;
DROP POLICY sar_select_shop ON public.sofia_action_recommendations;
DROP POLICY sar_service_role_all ON public.sofia_action_recommendations;
DROP POLICY sofia_action_recommendations_select_shop_members ON public.sofia_action_recommendations;
DROP POLICY sarl_select_shop ON public.sofia_action_review_log;
DROP POLICY sarl_service_role_all ON public.sofia_action_review_log;
DROP POLICY dz23_write_gate ON public.sofia_actions;
DROP POLICY sofia_actions_delete ON public.sofia_actions;
DROP POLICY sofia_actions_insert ON public.sofia_actions;
DROP POLICY sofia_actions_update ON public.sofia_actions;
DROP POLICY sofia_audit_own_insert ON public.sofia_audit_log;
DROP POLICY sofia_audit_own_select ON public.sofia_audit_log;
DROP POLICY sofia_cfg_member_all ON public.sofia_global_config;
DROP POLICY dept_members_all ON public.support_departments;
DROP POLICY "tenant_payment_accounts: primary owner read" ON public.tenant_payment_accounts;
DROP POLICY "members manage user_messages" ON public.user_messages;

-- a política de leitura que estava junto com a de escrita
CREATE POLICY ip_primary_owner_reads ON public.integration_providers FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, (SELECT auth.uid()))
         OR public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role));

REVOKE ALL ON TABLE
  public.idempotency_records, public.platform_health_checks, public.financial_ledger_entries, public.payment_refunds,
  public.professional_calendar_tokens, public.shop_secrets, public.push_subscriptions, public.device_tokens,
  public.pre_registered_businesses, public.pre_registration_claim_invites, public.pre_registration_claim_requests,
  public.shop_claim_invites, public.public_services_cache, public.sofia_action_recommendations,
  public.sofia_action_review_log, public.sofia_global_config, public.sofia_audit_log, public.shop_portfolio,
  public.support_departments, public.conversation_tags, public.automations, public.campaigns,
  public.activation_campaigns, public.activation_campaign_recipients, public.professional_regular_schedule,
  public.appointment_holds, public.blog_tags, public.blog_post_tags, public.demo_requests, public.platform_settings,
  public.user_messages, public.calendar_busy_blocks, public.payment_provider_events, public.payment_settlements,
  public.tenant_payment_accounts
  FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
  public.plan_entitlements, public.integration_providers, public.sofia_actions, public.shop_onboarding_state,
  public.pix_charges, public.stripe_subscriptions, public.pre_registration_events, public.review_notifications,
  public.sales_hint_events, public.sofia_customer_profiles, public.sofia_manager_snapshots,
  public.sofia_opportunities, public.sofia_quality_events, public.sofia_relationship_health,
  public.sofia_relationship_hint_events, public.sofia_return_drift_snapshots, public.sofia_return_predictions,
  public.whatsapp_campaign_recipients
  FROM PUBLIC, anon, authenticated;

-- ── cupom nasce sem uso (a alteração já era guardada por coupons_00_audit_guard) ──
CREATE FUNCTION private.brizu_cupom_nasce_sem_uso()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin') OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  NEW.used_count := 0;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_cupom_nasce_sem_uso() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER coupons_00_nasce_sem_uso BEFORE INSERT ON public.coupons
  FOR EACH ROW EXECUTE FUNCTION private.brizu_cupom_nasce_sem_uso();

-- as duas rotinas que só as políticas apagadas chamavam: a API também não as executa mais
REVOKE EXECUTE ON FUNCTION public.caller_can_see_professional(uuid), public.caller_owns_professional_calendar(uuid)
  FROM authenticated;

DO $prova$
DECLARE
  v_fechadas constant text[] := ARRAY[
    'idempotency_records', 'platform_health_checks', 'financial_ledger_entries', 'payment_refunds',
    'professional_calendar_tokens', 'shop_secrets', 'push_subscriptions', 'device_tokens',
    'pre_registered_businesses', 'pre_registration_claim_invites', 'pre_registration_claim_requests',
    'shop_claim_invites', 'public_services_cache', 'sofia_action_recommendations', 'sofia_action_review_log',
    'sofia_global_config', 'sofia_audit_log', 'shop_portfolio', 'support_departments', 'conversation_tags',
    'automations', 'campaigns', 'activation_campaigns', 'activation_campaign_recipients',
    'professional_regular_schedule', 'appointment_holds', 'blog_tags', 'blog_post_tags', 'demo_requests',
    'platform_settings', 'user_messages', 'calendar_busy_blocks', 'payment_provider_events', 'payment_settlements',
    'tenant_payment_accounts'];
  v_so_leitura constant text[] := ARRAY[
    'plan_entitlements', 'integration_providers', 'sofia_actions', 'shop_onboarding_state', 'pix_charges',
    'stripe_subscriptions', 'pre_registration_events', 'review_notifications', 'sales_hint_events',
    'sofia_customer_profiles', 'sofia_manager_snapshots', 'sofia_opportunities', 'sofia_quality_events',
    'sofia_relationship_health', 'sofia_relationship_hint_events', 'sofia_return_drift_snapshots',
    'sofia_return_predictions', 'whatsapp_campaign_recipients'];
  v_t text;
  v_r text;
  v_c regclass;
BEGIN
  FOREACH v_t IN ARRAY v_fechadas || v_so_leitura LOOP
    v_c := ('public.' || v_t)::regclass;
    IF NOT (SELECT c.relrowsecurity FROM pg_class AS c WHERE c.oid = v_c) THEN
      RAISE EXCEPTION '20261124003371: public.% com a RLS desligada', v_t;
    END IF;
    -- tabela e coluna: um GRANT de coluna sozinho também abre a porta
    FOREACH v_r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_any_column_privilege(v_r, v_c, 'INSERT, UPDATE, REFERENCES')
         OR has_table_privilege(v_r, v_c, 'DELETE, TRUNCATE, TRIGGER') THEN
        RAISE EXCEPTION '20261124003371: % ainda grava em public.%', v_r, v_t;
      END IF;
      IF v_t = ANY (v_fechadas) AND has_any_column_privilege(v_r, v_c, 'SELECT') THEN
        RAISE EXCEPTION '20261124003371: % ainda lê public.%', v_r, v_t;
      END IF;
    END LOOP;
    IF v_t = ANY (v_fechadas) AND EXISTS (SELECT 1 FROM pg_policies AS p WHERE p.schemaname = 'public' AND p.tablename = v_t) THEN
      RAISE EXCEPTION '20261124003371: sobrou política em public.%', v_t;
    END IF;
    IF NOT (has_table_privilege('service_role', v_c, 'SELECT') AND has_table_privilege('service_role', v_c, 'INSERT')) THEN
      RAISE EXCEPTION '20261124003371: o servidor perdeu acesso a public.%', v_t;
    END IF;
  END LOOP;
  FOREACH v_t IN ARRAY ARRAY['plan_entitlements', 'integration_providers', 'sofia_actions',
                             'shop_onboarding_state', 'pix_charges', 'stripe_subscriptions'] LOOP
    IF NOT has_any_column_privilege('authenticated', ('public.' || v_t)::regclass, 'SELECT') THEN
      RAISE EXCEPTION '20261124003371: a tela perdeu a leitura de public.%', v_t;
    END IF;
  END LOOP;
END $prova$;

COMMIT;

NOTIFY pgrst, 'reload schema';
