CREATE INDEX IF NOT EXISTS idx_shops_city_state ON public.shops (city, state);
ALTER TABLE public.shop_claim_invites ADD COLUMN IF NOT EXISTS sent_to text;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS whatsapp text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS neighborhood text,
  ADD COLUMN IF NOT EXISTS rating numeric(3,2);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='shops_rating_range_check') THEN
    ALTER TABLE public.shops ADD CONSTRAINT shops_rating_range_check
      CHECK (rating IS NULL OR (rating >= 0 AND rating <= 5));
  END IF;
END $$;

ALTER TABLE public.marketplace_imports
  ADD COLUMN IF NOT EXISTS updated_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ignored_rows integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.is_shop_member(_shop_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_shop_member(_shop_id, auth.uid());
$$;
GRANT EXECUTE ON FUNCTION public.is_shop_member(uuid) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.appointment_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  held_by UUID NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointment_holds_prof_time
  ON public.appointment_holds (professional_id, expires_at, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_appointment_holds_expires
  ON public.appointment_holds (expires_at);
CREATE INDEX IF NOT EXISTS idx_appointment_holds_held_by
  ON public.appointment_holds (held_by);

GRANT SELECT, INSERT, DELETE ON public.appointment_holds TO authenticated;
GRANT ALL ON public.appointment_holds TO service_role;

ALTER TABLE public.appointment_holds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users see own holds" ON public.appointment_holds;
CREATE POLICY "users see own holds"
  ON public.appointment_holds FOR SELECT
  TO authenticated
  USING (held_by = auth.uid());

DROP POLICY IF EXISTS "users delete own holds" ON public.appointment_holds;
CREATE POLICY "users delete own holds"
  ON public.appointment_holds FOR DELETE
  TO authenticated
  USING (held_by = auth.uid());

CREATE OR REPLACE FUNCTION public.hold_slot(
  _shop_id UUID, _professional_id UUID, _service_id UUID, _client_id UUID,
  _starts_at TIMESTAMPTZ, _ends_at TIMESTAMPTZ, _ttl_seconds INTEGER DEFAULT 90
) RETURNS TABLE(ok BOOLEAN, hold_id UUID, expires_at TIMESTAMPTZ, error TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid UUID := auth.uid();
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'not_authenticated'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_taken'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _uid
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_held'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'blocked'; RETURN;
  END IF;

  _exp := now() + make_interval(secs => _ttl);

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _uid
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, _client_id, _uid, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $$;

GRANT EXECUTE ON FUNCTION public.hold_slot(uuid,uuid,uuid,uuid,timestamptz,timestamptz,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_hold(_hold_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  DELETE FROM public.appointment_holds
   WHERE id = _hold_id AND held_by = _uid;
  RETURN FOUND;
END; $$;

GRANT EXECUTE ON FUNCTION public.release_hold(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cleanup_expired_appointment_holds()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _n INTEGER;
BEGIN
  DELETE FROM public.appointment_holds WHERE expires_at < now();
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE OR REPLACE FUNCTION public.book_appointment_safe(
  _shop_id UUID, _professional_id UUID, _service_id UUID, _client_id UUID,
  _starts_at TIMESTAMPTZ, _ends_at TIMESTAMPTZ, _price NUMERIC, _notes TEXT DEFAULT NULL
) RETURNS TABLE(ok BOOLEAN, appointment_id UUID, error TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _id UUID;
  _auth_user_id UUID;
BEGIN
  _auth_user_id := auth.uid();
  IF _auth_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text; RETURN;
  END IF;

  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND marketplace_visible = true AND plan_status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;

  IF _client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clients
    WHERE id = _client_id AND shop_id = _shop_id
      AND (auth_user_id = _auth_user_id OR user_id = _auth_user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text; RETURN;
  END IF;

  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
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
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _auth_user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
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

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _auth_user_id
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;

CREATE OR REPLACE FUNCTION public.cleanup_sofia_audit_log(retention_days INTEGER DEFAULT 90)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _days INTEGER := GREATEST(1, COALESCE(retention_days, 90));
  _n INTEGER := 0;
BEGIN
  DELETE FROM public.sofia_audit_log
   WHERE created_at < (now() - make_interval(days => _days));
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE OR REPLACE FUNCTION public.expire_shop_claim_invites()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _n INTEGER := 0;
BEGIN
  UPDATE public.shop_claim_invites
     SET status = 'expired'
   WHERE status = 'active' AND expires_at < now();
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE OR REPLACE FUNCTION public.reschedule_appointment_safe(
  _appointment_id uuid, _professional_id uuid, _starts_at timestamptz, _ends_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _shop uuid;
  _cur_prof uuid;
  _is_service_role boolean := (current_setting('request.jwt.claims', true)::jsonb->>'role') = 'service_role';
BEGIN
  SELECT shop_id, professional_id INTO _shop, _cur_prof
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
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

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop AND COALESCE(active, true) = true
  ) THEN
    RETURN QUERY SELECT false, 'professional_invalid'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE professional_id = _professional_id
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET professional_id = _professional_id,
         starts_at = _starts_at,
         ends_at   = _ends_at,
         updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.reschedule_appointment(
  _appointment_id uuid, _starts_at timestamptz, _ends_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _prof uuid;
  _shop uuid;
  _client uuid;
  _is_service_role boolean := (current_setting('request.jwt.claims', true)::jsonb->>'role') = 'service_role';
  _uid uuid := auth.uid();
BEGIN
  SELECT professional_id, shop_id, client_id
    INTO _prof, _shop, _client
    FROM public.appointments WHERE id = _appointment_id;
  IF _prof IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  IF NOT _is_service_role
     AND NOT public.is_shop_member(_shop)
     AND NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client AND user_id = _uid)
  THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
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
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE professional_id = _prof
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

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
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_appointment_safe(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment_safe(uuid, uuid, timestamptz, timestamptz) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.reschedule_appointment(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment(uuid, timestamptz, timestamptz) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.clients_self_update_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  is_member boolean := false;
BEGIN
  BEGIN
    is_member := public.is_shop_member(new.shop_id, auth.uid());
  EXCEPTION WHEN OTHERS THEN
    is_member := false;
  END;

  IF is_member THEN RETURN new; END IF;

  new.shop_id                     := old.shop_id;
  new.user_id                     := old.user_id;
  new.auth_user_id                := old.auth_user_id;
  new.loyalty_points              := old.loyalty_points;
  new.cashback_balance            := old.cashback_balance;
  new.reliability_score           := old.reliability_score;
  new.total_no_shows              := old.total_no_shows;
  new.total_completed             := old.total_completed;
  new.total_canceled              := old.total_canceled;
  new.stripe_customer_id          := old.stripe_customer_id;
  new.default_payment_method_id   := old.default_payment_method_id;
  new.preferred_professional_id   := old.preferred_professional_id;
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS clients_self_update_guard ON public.clients;
CREATE TRIGGER clients_self_update_guard
  BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_self_update_guard();

DROP POLICY IF EXISTS psc_anon_global_select ON public.public_services_cache;
CREATE POLICY psc_anon_global_select
  ON public.public_services_cache
  FOR SELECT TO anon
  USING (shop_id IS NULL);
GRANT SELECT ON public.public_services_cache TO anon;

ALTER VIEW public.marketplace_top_services SET (security_invoker = on);
ALTER VIEW public.marketplace_top_professionals SET (security_invoker = on);
ALTER VIEW public.marketplace_shop_stats SET (security_invoker = on);
ALTER VIEW public.marketplace_shops SET (security_invoker = on);
ALTER VIEW public.shop_public_kpis SET (security_invoker = on);

GRANT SELECT ON public.marketplace_top_services TO anon, authenticated;
GRANT SELECT ON public.marketplace_top_professionals TO anon, authenticated;
GRANT SELECT ON public.marketplace_shop_stats TO anon, authenticated;
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
GRANT SELECT ON public.shop_public_kpis TO anon, authenticated;

GRANT SELECT (
  id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude, phone, whatsapp, description,
  neighborhood, rating, whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url, public_domain,
  business_hours, marketplace_premium, marketplace_visible, plan_status,
  created_at, updated_at, amenities, payment_methods
) ON public.shops TO anon;

DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;
CREATE POLICY "Shops: public marketplace read"
ON public.shops FOR SELECT TO anon, authenticated
USING (marketplace_visible = true AND plan_status = 'active');

REVOKE SELECT (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM authenticated;
REVOKE SELECT (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shops TO service_role;
REVOKE UPDATE (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM anon;

CREATE OR REPLACE FUNCTION public.get_shop_sensitive_settings(_shop_id uuid)
RETURNS TABLE(
  id uuid, email text, cnpj text, legal_name text,
  whatsapp_instance text, whatsapp_instance_name text, mp_preapproval_id text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF NOT public.is_shop_owner(_shop_id, _uid) THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT s.id, s.email, s.cnpj, s.legal_name,
           s.whatsapp_instance, s.whatsapp_instance_name, s.mp_preapproval_id
      FROM public.shops s
     WHERE s.id = _shop_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shop_sensitive_settings(uuid) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  failure_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS push_subscriptions_shop_idx ON public.push_subscriptions(shop_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_subscriptions TO authenticated;
GRANT ALL ON public.push_subscriptions TO service_role;

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "push_subs_owner_select" ON public.push_subscriptions;
CREATE POLICY "push_subs_owner_select" ON public.push_subscriptions
  FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "push_subs_owner_insert" ON public.push_subscriptions;
CREATE POLICY "push_subs_owner_insert" ON public.push_subscriptions
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "push_subs_owner_update" ON public.push_subscriptions;
CREATE POLICY "push_subs_owner_update" ON public.push_subscriptions
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "push_subs_owner_delete" ON public.push_subscriptions;
CREATE POLICY "push_subs_owner_delete" ON public.push_subscriptions
  FOR DELETE TO authenticated USING (user_id = auth.uid());

DROP TRIGGER IF EXISTS push_subscriptions_updated_at ON public.push_subscriptions;
CREATE TRIGGER push_subscriptions_updated_at
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

REVOKE UPDATE (
  loyalty_points, cashback_balance, reliability_score, total_no_shows,
  total_completed, total_canceled, stripe_customer_id, default_payment_method_id,
  shop_id, user_id, auth_user_id, preferred_professional_id
) ON public.clients FROM authenticated;

GRANT UPDATE (name, phone, email, birthday, notes) ON public.clients TO authenticated;

CREATE TABLE IF NOT EXISTS public.ai_usage_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID,
  user_id UUID,
  feature TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  fallback_from TEXT,
  fallback_reason TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  estimated_cost NUMERIC(12,6),
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_usage_logs_shop_created_idx ON public.ai_usage_logs (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_feature_created_idx ON public.ai_usage_logs (feature, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_provider_created_idx ON public.ai_usage_logs (provider, created_at DESC);

GRANT SELECT ON public.ai_usage_logs TO authenticated;
GRANT ALL ON public.ai_usage_logs TO service_role;

ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop members can read their shop's AI usage" ON public.ai_usage_logs;
CREATE POLICY "Shop members can read their shop's AI usage"
ON public.ai_usage_logs FOR SELECT TO authenticated
USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS needs_owner_review BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.ensure_shop_defaults(_shop_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_services_count INT;
  v_pros_count INT;
  v_created_services INT := 0;
  v_created_pros INT := 0;
BEGIN
  IF _shop_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_shop_id');
  END IF;

  SELECT COUNT(*) INTO v_services_count
  FROM public.services WHERE shop_id = _shop_id AND active = true;

  IF v_services_count = 0 THEN
    INSERT INTO public.services (shop_id, name, duration_minutes, price, active)
    VALUES (_shop_id, 'Corte', 30, 0, true), (_shop_id, 'Barba', 30, 0, true);
    v_created_services := 2;
  END IF;

  SELECT COUNT(*) INTO v_pros_count
  FROM public.professionals WHERE shop_id = _shop_id AND active = true;

  IF v_pros_count = 0 THEN
    INSERT INTO public.professionals (shop_id, name, active)
    VALUES (_shop_id, 'Profissional da casa', true);
    v_created_pros := 1;
  END IF;

  IF v_created_services > 0 OR v_created_pros > 0 THEN
    UPDATE public.shops SET needs_owner_review = true WHERE id = _shop_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'created_services', v_created_services,
    'created_professionals', v_created_pros,
    'needs_owner_review', (v_created_services > 0 OR v_created_pros > 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_shop_defaults(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_shop_defaults(UUID) TO service_role;

DROP TABLE IF EXISTS public.mp_payments CASCADE;
DROP TABLE IF EXISTS public.mp_subscriptions CASCADE;
DROP TABLE IF EXISTS public.asaas_subscriptions CASCADE;

CREATE TABLE IF NOT EXISTS public.misticpay_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id TEXT NOT NULL UNIQUE,
  user_id UUID,
  shop_id UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  plan TEXT,
  cycle TEXT,
  amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDENTE',
  qr_code_base64 TEXT,
  qr_code_url TEXT,
  copy_paste TEXT,
  payer_name TEXT,
  payer_document TEXT,
  description TEXT,
  e2e TEXT,
  fee NUMERIC(12,2),
  raw JSONB,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.misticpay_transactions TO authenticated;
GRANT ALL ON public.misticpay_transactions TO service_role;

ALTER TABLE public.misticpay_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own misticpay transactions" ON public.misticpay_transactions;
CREATE POLICY "Users can view their own misticpay transactions"
  ON public.misticpay_transactions FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_misticpay_transactions_user_id ON public.misticpay_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_misticpay_transactions_shop_id ON public.misticpay_transactions(shop_id);
CREATE INDEX IF NOT EXISTS idx_misticpay_transactions_status ON public.misticpay_transactions(status);

DROP TRIGGER IF EXISTS update_misticpay_transactions_updated_at ON public.misticpay_transactions;
CREATE TRIGGER update_misticpay_transactions_updated_at
  BEFORE UPDATE ON public.misticpay_transactions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE EXTENSION IF NOT EXISTS pg_cron;
DO $$ BEGIN PERFORM cron.unschedule('cleanup-appointment-holds'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('cleanup-sofia-audit-log'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('expire-shop-claim-invites'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('cleanup-appointment-holds', '*/5 * * * *', $$ SELECT public.cleanup_expired_appointment_holds(); $$);
SELECT cron.schedule('cleanup-sofia-audit-log', '10 3 * * *', $$ SELECT public.cleanup_sofia_audit_log(90); $$);
SELECT cron.schedule('expire-shop-claim-invites', '0 * * * *', $$ SELECT public.expire_shop_claim_invites(); $$);