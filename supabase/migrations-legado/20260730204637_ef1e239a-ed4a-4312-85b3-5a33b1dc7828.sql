CREATE TABLE IF NOT EXISTS public.professional_calendar_tokens (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at TIMESTAMPTZ,
  calendar_id TEXT DEFAULT 'primary',
  scope TEXT,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (professional_id, provider)
);
CREATE INDEX IF NOT EXISTS idx_pct_professional ON public.professional_calendar_tokens(professional_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.professional_calendar_tokens TO authenticated;
GRANT ALL ON public.professional_calendar_tokens TO service_role;
ALTER TABLE public.professional_calendar_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Pro can view own calendar tokens" ON public.professional_calendar_tokens;
CREATE POLICY "Pro can view own calendar tokens"
ON public.professional_calendar_tokens FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM public.professionals p WHERE p.id = professional_id AND p.user_id = auth.uid())
  OR public.has_role(auth.uid(), 'owner')
  OR public.has_role(auth.uid(), 'admin')
  OR public.has_role(auth.uid(), 'super_admin')
);
DROP POLICY IF EXISTS "Pro can delete own calendar tokens" ON public.professional_calendar_tokens;
CREATE POLICY "Pro can delete own calendar tokens"
ON public.professional_calendar_tokens FOR DELETE TO authenticated
USING (
  EXISTS (SELECT 1 FROM public.professionals p WHERE p.id = professional_id AND p.user_id = auth.uid())
  OR public.has_role(auth.uid(), 'owner')
  OR public.has_role(auth.uid(), 'admin')
  OR public.has_role(auth.uid(), 'super_admin')
);
DROP TRIGGER IF EXISTS trg_pct_updated_at ON public.professional_calendar_tokens;
CREATE TRIGGER trg_pct_updated_at
BEFORE UPDATE ON public.professional_calendar_tokens
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS google_event_id TEXT;
CREATE INDEX IF NOT EXISTS idx_appointments_google_event_id ON public.appointments(google_event_id) WHERE google_event_id IS NOT NULL;
DROP POLICY IF EXISTS "Shops: public read" ON public.shops;
DROP POLICY IF EXISTS "Shops: anon public read" ON public.shops;
CREATE POLICY "Shops: anon public read" ON public.shops FOR SELECT TO anon USING (true);
DROP POLICY IF EXISTS "Shops: authenticated public read" ON public.shops;
CREATE POLICY "Shops: authenticated public read" ON public.shops FOR SELECT TO authenticated USING (true);
REVOKE SELECT (evolution_webhook_secret, ai_system_prompt, whatsapp_instance, whatsapp_instance_name, cnpj, legal_name)
  ON public.shops FROM anon;
REVOKE SELECT (commission_pct) ON public.professionals FROM anon;
REVOKE SELECT (commission_pct) ON public.services FROM anon;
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
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) TO anon, authenticated;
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
REVOKE EXECUTE ON FUNCTION public.increment_blog_post_views(text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_blog_post_views(text) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.suggest_alternative_professionals(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.link_clients_to_auth_user(uuid, text, text) FROM PUBLIC;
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
CREATE OR REPLACE FUNCTION public.book_appointment_safe(
  _shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamptz, _ends_at timestamptz, _price numeric, _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id uuid;
BEGIN
  IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;
  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;
CREATE OR REPLACE FUNCTION public.cancel_appointment(_appointment_id uuid, _reason text DEFAULT NULL)
RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.appointments WHERE id = _appointment_id) THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;
  UPDATE public.appointments
  SET status = 'canceled',
      notes = COALESCE(notes,'') || CASE WHEN _reason IS NULL THEN '' ELSE E'\n[cancel] '||_reason END,
      updated_at = now()
  WHERE id = _appointment_id;
  RETURN QUERY SELECT true, NULL::text;
EXCEPTION WHEN OTHERS THEN
  RETURN QUERY SELECT false, 'internal_error'::text;
END; $$;
CREATE OR REPLACE FUNCTION public.reschedule_appointment(_appointment_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _prof uuid;
BEGIN
  SELECT professional_id INTO _prof FROM public.appointments WHERE id = _appointment_id;
  IF _prof IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_prof::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _prof AND id <> _appointment_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  UPDATE public.appointments
  SET starts_at = _starts_at, ends_at = _ends_at, updated_at = now()
  WHERE id = _appointment_id;
  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END; $$;
GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_appointment(uuid,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment(uuid,timestamptz,timestamptz) TO authenticated, service_role;
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS payment_provider TEXT NOT NULL DEFAULT 'stripe';
CREATE TABLE IF NOT EXISTS public.mp_subscriptions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL,
  mp_preapproval_id TEXT NOT NULL UNIQUE,
  plan_id TEXT,
  payer_email TEXT,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BRL',
  frequency INT NOT NULL DEFAULT 1,
  frequency_type TEXT NOT NULL DEFAULT 'months',
  status TEXT NOT NULL DEFAULT 'pending',
  next_payment_date TIMESTAMPTZ,
  init_point TEXT,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_user_id ON public.mp_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_status ON public.mp_subscriptions(status);
GRANT SELECT ON public.mp_subscriptions TO authenticated;
GRANT ALL ON public.mp_subscriptions TO service_role;
ALTER TABLE public.mp_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own mp_subscriptions" ON public.mp_subscriptions;
CREATE POLICY "Users read own mp_subscriptions"
  ON public.mp_subscriptions FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE TABLE IF NOT EXISTS public.mp_payments (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID,
  mp_payment_id TEXT NOT NULL UNIQUE,
  mp_preapproval_id TEXT,
  mp_subscription_id UUID REFERENCES public.mp_subscriptions(id) ON DELETE SET NULL,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BRL',
  payment_method TEXT,
  payment_type TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  status_detail TEXT,
  external_reference TEXT,
  description TEXT,
  payer_email TEXT,
  raw JSONB,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mp_payments_user_id ON public.mp_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_mp_payments_status ON public.mp_payments(status);
CREATE INDEX IF NOT EXISTS idx_mp_payments_preapproval ON public.mp_payments(mp_preapproval_id);
GRANT SELECT ON public.mp_payments TO authenticated;
GRANT ALL ON public.mp_payments TO service_role;
ALTER TABLE public.mp_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own mp_payments" ON public.mp_payments;
CREATE POLICY "Users read own mp_payments"
  ON public.mp_payments FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
DROP TRIGGER IF EXISTS update_mp_subscriptions_updated_at ON public.mp_subscriptions;
CREATE TRIGGER update_mp_subscriptions_updated_at
  BEFORE UPDATE ON public.mp_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS update_mp_payments_updated_at ON public.mp_payments;
CREATE TRIGGER update_mp_payments_updated_at
  BEFORE UPDATE ON public.mp_payments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();