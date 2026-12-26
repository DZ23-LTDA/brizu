-- Desfaz 20261124003371 (escrita sem uso fechada; cupom sem uso).
-- ATENÇÃO: reabre as falhas. Quem chama a API volta a criar pedido de posse já verificado, a registrar cobrança e
-- lançamento financeiro e a criar cupom "já usado". O app novo funciona com o banco de antes: use só se uma tela perder algo que precisava, e por pouco tempo.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER coupons_00_nasce_sem_uso ON public.coupons;
DROP FUNCTION private.brizu_cupom_nasce_sem_uso();

GRANT SELECT (professional_id, start_time, end_time, id) ON TABLE public.calendar_busy_blocks TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.idempotency_records, public.platform_health_checks, public.financial_ledger_entries, public.payment_refunds,
  public.professional_calendar_tokens, public.shop_secrets, public.push_subscriptions,
  public.pre_registered_businesses, public.pre_registration_claim_invites, public.pre_registration_claim_requests,
  public.shop_claim_invites, public.public_services_cache, public.sofia_action_recommendations,
  public.sofia_action_review_log, public.sofia_global_config, public.sofia_audit_log, public.shop_portfolio,
  public.support_departments, public.conversation_tags, public.automations, public.campaigns,
  public.activation_campaigns, public.activation_campaign_recipients, public.professional_regular_schedule,
  public.appointment_holds, public.blog_tags, public.blog_post_tags, public.demo_requests, public.platform_settings,
  public.user_messages, public.calendar_busy_blocks, public.payment_provider_events, public.payment_settlements,
  public.tenant_payment_accounts
  TO authenticated;
GRANT SELECT, DELETE ON TABLE
  public.device_tokens
  TO authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE
  public.plan_entitlements, public.integration_providers, public.shop_onboarding_state, public.stripe_subscriptions,
  public.pre_registration_events, public.review_notifications, public.sales_hint_events,
  public.sofia_customer_profiles, public.sofia_manager_snapshots, public.sofia_opportunities,
  public.sofia_quality_events, public.sofia_relationship_health, public.sofia_relationship_hint_events,
  public.sofia_return_drift_snapshots, public.sofia_return_predictions, public.whatsapp_campaign_recipients
  TO authenticated;
GRANT INSERT ON TABLE
  public.sofia_actions
  TO authenticated;

DROP POLICY ip_primary_owner_reads ON public.integration_providers;
CREATE POLICY "platform admins manage activation recipients" ON public.activation_campaign_recipients TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
CREATE POLICY "platform admins manage activation campaigns" ON public.activation_campaigns TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
CREATE POLICY "users delete own holds" ON public.appointment_holds FOR DELETE TO authenticated
  USING ((held_by = auth.uid()));
CREATE POLICY "users see own holds" ON public.appointment_holds FOR SELECT TO authenticated
  USING ((held_by = auth.uid()));
CREATE POLICY "automations members read" ON public.automations FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "automations owners write" ON public.automations TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY dz23_write_gate ON public.automations AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY "Admins manage post-tags" ON public.blog_post_tags TO authenticated
  USING (public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role));
CREATE POLICY "Post-tags are public" ON public.blog_post_tags FOR SELECT TO PUBLIC
  USING (true);
CREATE POLICY "Admins manage tags" ON public.blog_tags TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "Tags are public" ON public.blog_tags FOR SELECT TO PUBLIC
  USING (true);
CREATE POLICY calendar_busy_blocks_read ON public.calendar_busy_blocks FOR SELECT TO authenticated
  USING (public.caller_can_see_professional(professional_id));
CREATE POLICY "campaigns members read" ON public.campaigns FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "campaigns owners write" ON public.campaigns TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY dz23_write_gate ON public.campaigns AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY dz23_write_gate ON public.conversation_tags AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY tags_member_all ON public.conversation_tags TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "Admins manage demos" ON public.demo_requests TO authenticated
  USING (public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role));
CREATE POLICY "Admins read demos" ON public.demo_requests FOR SELECT TO authenticated
  USING (public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role));
CREATE POLICY "Anyone can request demo" ON public.demo_requests FOR INSERT TO anon
  WITH CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 120) AND ((length(btrim(phone)) >= 8) AND (length(btrim(phone)) <= 30)) AND ((email IS NULL) OR (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text)) AND (status = 'new'::text)));
CREATE POLICY "Auth can request demo" ON public.demo_requests FOR INSERT TO authenticated
  WITH CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 120) AND ((length(btrim(phone)) >= 8) AND (length(btrim(phone)) <= 30)) AND ((email IS NULL) OR (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text)) AND (status = 'new'::text)));
CREATE POLICY device_tokens_delete_own ON public.device_tokens FOR DELETE TO authenticated
  USING ((user_id = auth.uid()));
CREATE POLICY device_tokens_select_own ON public.device_tokens FOR SELECT TO authenticated
  USING ((user_id = auth.uid()));
CREATE POLICY dz23_write_gate ON public.financial_ledger_entries AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY "ledger: primary owner insert" ON public.financial_ledger_entries FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "ledger: primary owner read" ON public.financial_ledger_entries FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY idem_insert_tenant ON public.idempotency_records FOR INSERT TO authenticated
  WITH CHECK ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY idem_select_tenant ON public.idempotency_records FOR SELECT TO authenticated
  USING ((tenant_id IN ( SELECT s.id
   FROM public.shops s
  WHERE (EXISTS ( SELECT 1
           FROM public.shop_members sm
          WHERE ((sm.shop_id = s.id) AND (sm.user_id = auth.uid())))))));
CREATE POLICY ip_primary_owner_only ON public.integration_providers TO authenticated
  USING ((public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)))
  WITH CHECK ((public.is_shop_primary_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)));
CREATE POLICY "provider_events: primary owner read" ON public.payment_provider_events FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "refunds: primary owner insert" ON public.payment_refunds FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "refunds: primary owner read" ON public.payment_refunds FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "settlements: primary owner read" ON public.payment_settlements FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "plan_entitlements: super_admin administra" ON public.plan_entitlements TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "super_admin insert health checks" ON public.platform_health_checks FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "super_admin read health checks" ON public.platform_health_checks FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "super_admin manages platform settings" ON public.platform_settings TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "platform admins manage pre registrations" ON public.pre_registered_businesses TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
CREATE POLICY "platform admins manage prereg invites" ON public.pre_registration_claim_invites TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
CREATE POLICY "platform admins manage catalog claims" ON public.pre_registration_claim_requests TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
CREATE POLICY "requesters create own catalog claims" ON public.pre_registration_claim_requests FOR INSERT TO authenticated
  WITH CHECK ((requester_id = auth.uid()));
CREATE POLICY "requesters read own catalog claims" ON public.pre_registration_claim_requests FOR SELECT TO authenticated
  USING (((requester_id = auth.uid()) OR public.is_super_admin(auth.uid())));
CREATE POLICY pct_modify_owner_only ON public.professional_calendar_tokens TO authenticated
  USING (public.caller_owns_professional_calendar(professional_id))
  WITH CHECK (public.caller_owns_professional_calendar(professional_id));
CREATE POLICY pct_select_owner_only ON public.professional_calendar_tokens FOR SELECT TO authenticated
  USING (public.caller_owns_professional_calendar(professional_id));
CREATE POLICY "prs: members read" ON public.professional_regular_schedule FOR SELECT TO PUBLIC
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "prs: owner write" ON public.professional_regular_schedule TO PUBLIC
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY psc_anon_global_select ON public.public_services_cache FOR SELECT TO anon
  USING ((shop_id IS NULL));
CREATE POLICY psc_member_select ON public.public_services_cache FOR SELECT TO authenticated
  USING (((shop_id IS NULL) OR public.is_shop_member(shop_id, auth.uid())));
CREATE POLICY psc_service_delete ON public.public_services_cache FOR DELETE TO service_role
  USING (true);
CREATE POLICY psc_service_insert ON public.public_services_cache FOR INSERT TO service_role
  WITH CHECK (true);
CREATE POLICY psc_service_update ON public.public_services_cache FOR UPDATE TO service_role
  USING (true)
  WITH CHECK (true);
CREATE POLICY push_subs_owner_delete ON public.push_subscriptions FOR DELETE TO authenticated
  USING ((user_id = auth.uid()));
CREATE POLICY push_subs_owner_insert ON public.push_subscriptions FOR INSERT TO authenticated
  WITH CHECK (((user_id = auth.uid()) AND ((shop_id IS NULL) OR public.is_shop_member(shop_id, auth.uid()))));
CREATE POLICY push_subs_owner_select ON public.push_subscriptions FOR SELECT TO authenticated
  USING ((user_id = auth.uid()));
CREATE POLICY push_subs_owner_update ON public.push_subscriptions FOR UPDATE TO authenticated
  USING ((user_id = auth.uid()))
  WITH CHECK (((user_id = auth.uid()) AND ((shop_id IS NULL) OR public.is_shop_member(shop_id, auth.uid()))));
CREATE POLICY shop_claim_invites_admin_all ON public.shop_claim_invites TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "beauty segments owner delete" ON public.shop_onboarding_state AS RESTRICTIVE FOR DELETE TO authenticated
  USING (((business_segments IS NULL) OR (EXISTS ( SELECT 1
   FROM public.shops s
  WHERE ((s.id = shop_onboarding_state.shop_id) AND (s.owner_id = auth.uid()) AND (s.business_type = ANY (ARRAY['salao'::text, 'estetica'::text])))))));
CREATE POLICY "sos: primary owner write" ON public.shop_onboarding_state TO authenticated
  USING (
CASE
    WHEN (EXISTS ( SELECT 1
       FROM public.shops s
      WHERE ((s.id = shop_onboarding_state.shop_id) AND (s.business_type = 'barbearia'::text)))) THEN public.is_shop_primary_owner(shop_id, auth.uid())
    ELSE public.is_shop_owner(shop_id, auth.uid())
END)
  WITH CHECK (
CASE
    WHEN (EXISTS ( SELECT 1
       FROM public.shops s
      WHERE ((s.id = shop_onboarding_state.shop_id) AND (s.business_type = 'barbearia'::text)))) THEN public.is_shop_primary_owner(shop_id, auth.uid())
    ELSE public.is_shop_owner(shop_id, auth.uid())
END);
CREATE POLICY "Anyone can view portfolio" ON public.shop_portfolio FOR SELECT TO PUBLIC
  USING (true);
CREATE POLICY "Shop members manage portfolio" ON public.shop_portfolio TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY dz23_write_gate ON public.shop_portfolio AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY "Shop primary owner manages own secrets" ON public.shop_secrets TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY sar_select_shop ON public.sofia_action_recommendations FOR SELECT TO authenticated
  USING ((public.is_shop_member(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)));
CREATE POLICY sar_service_role_all ON public.sofia_action_recommendations TO service_role
  USING (true)
  WITH CHECK (true);
CREATE POLICY sofia_action_recommendations_select_shop_members ON public.sofia_action_recommendations FOR SELECT TO authenticated
  USING ((public.is_shop_member(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)));
CREATE POLICY sarl_select_shop ON public.sofia_action_review_log FOR SELECT TO authenticated
  USING ((public.is_shop_member(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)));
CREATE POLICY sarl_service_role_all ON public.sofia_action_review_log TO service_role
  USING (true)
  WITH CHECK (true);
CREATE POLICY dz23_write_gate ON public.sofia_actions AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY sofia_actions_delete ON public.sofia_actions FOR DELETE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY sofia_actions_insert ON public.sofia_actions FOR INSERT TO authenticated
  WITH CHECK ((public.is_shop_owner(shop_id, ( SELECT auth.uid() AS uid)) AND (created_by = ( SELECT auth.uid() AS uid))));
CREATE POLICY sofia_actions_update ON public.sofia_actions FOR UPDATE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY sofia_audit_own_insert ON public.sofia_audit_log FOR INSERT TO authenticated
  WITH CHECK ((user_id = auth.uid()));
CREATE POLICY sofia_audit_own_select ON public.sofia_audit_log FOR SELECT TO authenticated
  USING (((user_id = auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role)));
CREATE POLICY sofia_cfg_member_all ON public.sofia_global_config TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY dept_members_all ON public.support_departments TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "tenant_payment_accounts: primary owner read" ON public.tenant_payment_accounts FOR SELECT TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));
CREATE POLICY "members manage user_messages" ON public.user_messages TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
GRANT EXECUTE ON FUNCTION public.caller_can_see_professional(uuid), public.caller_owns_professional_calendar(uuid)
  TO authenticated;
COMMIT;

NOTIFY pgrst, 'reload schema';
