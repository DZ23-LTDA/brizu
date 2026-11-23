
-- ============================================================
-- 1) SHOPS: bloquear leitura pública de campos sensíveis
-- ============================================================
DROP POLICY IF EXISTS "Shops: public read" ON public.shops;

CREATE POLICY "Shops: anon public read"
  ON public.shops FOR SELECT TO anon
  USING (true);

CREATE POLICY "Shops: authenticated public read"
  ON public.shops FOR SELECT TO authenticated
  USING (true);

REVOKE SELECT (evolution_webhook_secret, ai_system_prompt, whatsapp_instance, whatsapp_instance_name, cnpj, legal_name)
  ON public.shops FROM anon;

-- ============================================================
-- 2) PROFESSIONALS / SERVICES: esconder commission_pct do anon
-- ============================================================
REVOKE SELECT (commission_pct) ON public.professionals FROM anon;
REVOKE SELECT (commission_pct) ON public.services FROM anon;

-- ============================================================
-- 4) Políticas que estavam em {public} → {authenticated}
-- ============================================================
DROP POLICY IF EXISTS wa_msg_members_all ON public.whatsapp_messages;
CREATE POLICY wa_msg_members_all ON public.whatsapp_messages
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS wa_conv_members_all ON public.whatsapp_conversations;
CREATE POLICY wa_conv_members_all ON public.whatsapp_conversations
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS wa_ar_members_all ON public.whatsapp_auto_replies;
CREATE POLICY wa_ar_members_all ON public.whatsapp_auto_replies
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS wa_tpl_members_all ON public.whatsapp_templates;
CREATE POLICY wa_tpl_members_all ON public.whatsapp_templates
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS loyalty_tx_members ON public.loyalty_transactions;
CREATE POLICY loyalty_tx_members ON public.loyalty_transactions
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS loyalty_acc_members ON public.loyalty_accounts;
CREATE POLICY loyalty_acc_members ON public.loyalty_accounts
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS loyalty_rew_members ON public.loyalty_rewards;
CREATE POLICY loyalty_rew_members ON public.loyalty_rewards
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS fin_entries_members ON public.finance_entries;
CREATE POLICY fin_entries_members ON public.finance_entries
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS fin_cat_members ON public.finance_categories;
CREATE POLICY fin_cat_members ON public.finance_categories
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- ============================================================
-- 5) Storage: UPDATE/DELETE de membros no bucket whatsapp-media
-- ============================================================
DROP POLICY IF EXISTS "shop members update whatsapp-media" ON storage.objects;
CREATE POLICY "shop members update whatsapp-media"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  )
  WITH CHECK (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  );

DROP POLICY IF EXISTS "shop members delete whatsapp-media" ON storage.objects;
CREATE POLICY "shop members delete whatsapp-media"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  );

-- ============================================================
-- 6/7) SECURITY DEFINER: revogar PUBLIC, conceder só ao necessário
-- ============================================================

-- Helpers usados em policies (precisam ser executáveis pelos papéis que consultam as tabelas)
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) TO anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) TO anon, authenticated;

-- RPCs chamadas pelo cliente autenticado
REVOKE EXECUTE ON FUNCTION public.assume_conversation(uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.assume_conversation(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.release_conversation(uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.release_conversation(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.link_my_client_records() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.link_my_client_records() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_primary_role(uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_primary_role(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_effective_plan(uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_effective_plan(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.has_active_plan(uuid, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.has_active_plan(uuid, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) TO authenticated;

-- Públicas (blog)
REVOKE EXECUTE ON FUNCTION public.increment_blog_post_views(text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_blog_post_views(text) TO anon, authenticated;

-- Apenas service_role (chamadas exclusivamente via supabaseAdmin no servidor)
REVOKE EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.suggest_alternative_professionals(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.link_clients_to_auth_user(uuid, text, text) FROM PUBLIC;

-- Trigger-only functions: revogar de PUBLIC (não são chamadas por papel via API)
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.bump_wa_conversation() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.apply_loyalty_tx() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.apply_stock_movement() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.recalc_client_reliability() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.recalc_comanda_total() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.on_comanda_closed() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.deactivate_prev_overrides() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.set_checkin_token() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC;
