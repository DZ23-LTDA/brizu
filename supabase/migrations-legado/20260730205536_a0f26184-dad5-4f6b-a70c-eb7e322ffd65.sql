ALTER TABLE public.sofia_actions DROP CONSTRAINT IF EXISTS sofia_actions_kind_check;
ALTER TABLE public.sofia_actions ADD CONSTRAINT sofia_actions_kind_check
  CHECK (kind = ANY (ARRAY[
    'campaign_dormant','campaign_at_risk','campaign_birthday','campaign_low_occupancy','custom',
    'appointment_create','appointment_update','appointment_cancel','appointment_reschedule'
  ]));
ALTER TABLE public.sofia_actions ADD COLUMN IF NOT EXISTS appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL;
ALTER TABLE public.sofia_actions ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.clients(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sofia_actions_appointment_idx ON public.sofia_actions(appointment_id);
CREATE INDEX IF NOT EXISTS sofia_actions_customer_idx ON public.sofia_actions(customer_id);
CREATE INDEX IF NOT EXISTS sofia_actions_shop_kind_idx ON public.sofia_actions(shop_id, kind, created_at DESC);
CREATE OR REPLACE FUNCTION public.sofia_log_appointment_action(
  _shop_id uuid,
  _kind text,
  _title text,
  _appointment_id uuid DEFAULT NULL,
  _customer_id uuid DEFAULT NULL,
  _input jsonb DEFAULT '{}'::jsonb,
  _output jsonb DEFAULT '{}'::jsonb,
  _status text DEFAULT 'succeeded'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _id uuid;
BEGIN
  IF _kind NOT IN ('appointment_create','appointment_update','appointment_cancel','appointment_reschedule') THEN
    RAISE EXCEPTION 'invalid sofia appointment kind: %', _kind;
  END IF;
  INSERT INTO public.sofia_actions
    (shop_id, kind, title, payload, result, status, appointment_id, customer_id, executed_at)
  VALUES
    (_shop_id, _kind, _title, COALESCE(_input,'{}'::jsonb), COALESCE(_output,'{}'::jsonb), _status, _appointment_id, _customer_id, now())
  RETURNING id INTO _id;
  RETURN _id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.sofia_log_appointment_action(uuid,text,text,uuid,uuid,jsonb,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sofia_log_appointment_action(uuid,text,text,uuid,uuid,jsonb,jsonb,text) TO authenticated, service_role;
CREATE TABLE IF NOT EXISTS public.shop_portfolio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE SET NULL,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  title TEXT,
  description TEXT,
  before_url TEXT NOT NULL,
  after_url TEXT NOT NULL,
  before_path TEXT,
  after_path TEXT,
  is_featured BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shop_portfolio_shop ON public.shop_portfolio(shop_id, sort_order DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_portfolio_featured ON public.shop_portfolio(shop_id, is_featured) WHERE is_featured = true;
CREATE INDEX IF NOT EXISTS idx_shop_portfolio_prof ON public.shop_portfolio(professional_id);
GRANT SELECT ON public.shop_portfolio TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_portfolio TO authenticated;
GRANT ALL ON public.shop_portfolio TO service_role;
ALTER TABLE public.shop_portfolio ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can view portfolio" ON public.shop_portfolio;
CREATE POLICY "Anyone can view portfolio" ON public.shop_portfolio
  FOR SELECT USING (true);
DROP POLICY IF EXISTS "Shop members manage portfolio" ON public.shop_portfolio;
CREATE POLICY "Shop members manage portfolio" ON public.shop_portfolio
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
DROP TRIGGER IF EXISTS trg_shop_portfolio_updated_at ON public.shop_portfolio;
CREATE TRIGGER trg_shop_portfolio_updated_at
  BEFORE UPDATE ON public.shop_portfolio
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS amenities JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_shops_amenities ON public.shops USING GIN (amenities);
ALTER TABLE public.shop_photos
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'ambiente',
  ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'image';
CREATE OR REPLACE FUNCTION public.validate_shop_photo_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.category NOT IN ('ambiente','equipe','trabalhos','produtos','eventos','videos') THEN
    RAISE EXCEPTION 'invalid shop_photos.category: %', NEW.category;
  END IF;
  IF NEW.media_type NOT IN ('image','video') THEN
    RAISE EXCEPTION 'invalid shop_photos.media_type: %', NEW.media_type;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_shop_photos_validate ON public.shop_photos;
CREATE TRIGGER trg_shop_photos_validate
  BEFORE INSERT OR UPDATE ON public.shop_photos
  FOR EACH ROW EXECUTE FUNCTION public.validate_shop_photo_category();
CREATE INDEX IF NOT EXISTS idx_shop_photos_category ON public.shop_photos(shop_id, category, sort_order);
CREATE OR REPLACE VIEW public.shop_public_kpis
WITH (security_invoker = true)
AS
SELECT
  s.id AS shop_id,
  s.slug,
  EXTRACT(YEAR FROM age(now(), s.created_at))::int AS years_in_business,
  COALESCE((SELECT COUNT(DISTINCT a.client_id) FROM public.appointments a
            WHERE a.shop_id = s.id AND a.status = 'completed'), 0)::int AS clients_served,
  COALESCE((SELECT COUNT(*) FROM public.appointments a
            WHERE a.shop_id = s.id AND a.status = 'completed'), 0)::int AS appointments_completed,
  COALESCE((SELECT COUNT(*) FROM public.professionals p
            WHERE p.shop_id = s.id AND p.active = true), 0)::int AS active_professionals,
  COALESCE((SELECT COUNT(*) FROM public.shop_reviews r WHERE r.shop_id = s.id), 0)::int AS reviews_count,
  COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 2) FROM public.shop_reviews r WHERE r.shop_id = s.id), 0)::numeric AS avg_rating
FROM public.shops s;
GRANT SELECT ON public.shop_public_kpis TO anon, authenticated;
DROP VIEW IF EXISTS public.marketplace_shops;
CREATE VIEW public.marketplace_shops
WITH (security_invoker = true)
AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
       address, city, state, zip, latitude, longitude, phone,
       whatsapp_instance_name, whatsapp_status,
       instagram_url, facebook_url, tiktok_url, website_url, public_domain,
       business_hours, marketplace_premium,
       created_at, updated_at,
       amenities
  FROM public.shops
 WHERE marketplace_visible = true AND plan_status = 'active';
GRANT SELECT ON public.marketplace_shops TO anon, authenticated, service_role;
DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;
DROP POLICY IF EXISTS "Cli: public booking self update" ON public.clients;
DROP POLICY IF EXISTS "Cli: public booking self read" ON public.clients;
CREATE POLICY "Cli: public booking self read"
ON public.clients FOR SELECT TO authenticated
USING (auth_user_id = auth.uid() OR user_id = auth.uid());
CREATE POLICY "Cli: public booking self insert"
ON public.clients FOR INSERT TO authenticated
WITH CHECK (auth_user_id = auth.uid() OR user_id = auth.uid());
CREATE POLICY "Cli: public booking self update"
ON public.clients FOR UPDATE TO authenticated
USING (auth_user_id = auth.uid() OR user_id = auth.uid())
WITH CHECK (auth_user_id = auth.uid() OR user_id = auth.uid());
CREATE OR REPLACE FUNCTION public.book_appointment_safe(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _id uuid;
  _auth_user_id uuid;
BEGIN
  _auth_user_id := auth.uid();
  IF _auth_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text; RETURN;
  END IF;
  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id
      AND marketplace_visible = true
      AND plan_status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clients
    WHERE id = _client_id
      AND shop_id = _shop_id
      AND (auth_user_id = _auth_user_id OR user_id = _auth_user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true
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
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, numeric, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, numeric, text) TO authenticated, service_role;
DROP POLICY IF EXISTS "Appt: anon book" ON public.appointments;
CREATE OR REPLACE FUNCTION public.upsert_public_booking_client(_shop_id uuid, _name text, _phone text, _email text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _auth_user_id uuid;
  _client_id uuid;
BEGIN
  _auth_user_id := auth.uid();
  IF _auth_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id
      AND marketplace_visible = true
      AND plan_status = 'active'
  ) THEN
    RAISE EXCEPTION 'shop_not_found';
  END IF;
  IF length(trim(coalesce(_name, ''))) < 2 THEN
    RAISE EXCEPTION 'invalid_name';
  END IF;
  IF length(regexp_replace(coalesce(_phone, ''), '\D', '', 'g')) < 10 THEN
    RAISE EXCEPTION 'invalid_phone';
  END IF;
  SELECT id INTO _client_id
  FROM public.clients
  WHERE shop_id = _shop_id AND phone = _phone
  LIMIT 1;
  IF _client_id IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id, user_id)
    VALUES (_shop_id, trim(_name), _phone, nullif(trim(coalesce(_email, '')), ''), _auth_user_id, _auth_user_id)
    RETURNING id INTO _client_id;
    RETURN _client_id;
  END IF;
  UPDATE public.clients
  SET
    name = trim(_name),
    email = coalesce(nullif(trim(coalesce(_email, '')), ''), email),
    auth_user_id = coalesce(auth_user_id, _auth_user_id),
    user_id = coalesce(user_id, _auth_user_id),
    updated_at = now()
  WHERE id = _client_id
    AND (auth_user_id IS NULL OR auth_user_id = _auth_user_id)
    AND (user_id IS NULL OR user_id = _auth_user_id)
  RETURNING id INTO _client_id;
  IF _client_id IS NULL THEN
    RAISE EXCEPTION 'client_already_linked';
  END IF;
  RETURN _client_id;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text) TO authenticated, service_role;
DROP POLICY IF EXISTS "Pro: anon read" ON public.professionals;
DROP POLICY IF EXISTS "Prof: public read" ON public.professionals;
DROP POLICY IF EXISTS "Srv: public read" ON public.services;
DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;
REVOKE SELECT ON public.professionals FROM anon;
REVOKE SELECT ON public.services FROM anon;
REVOKE SELECT ON public.shops FROM anon;
CREATE OR REPLACE VIEW public.public_professionals AS
SELECT id, shop_id, name, specialty, photo_url, active, created_at, updated_at
FROM public.professionals
WHERE active = true;
CREATE OR REPLACE VIEW public.public_services AS
SELECT id, shop_id, name, category, price, duration_minutes, active, created_at, updated_at
FROM public.services
WHERE active = true;
COMMENT ON VIEW public.public_professionals IS
  'Public marketplace view of professionals — excludes user_id and commission_pct.';
COMMENT ON VIEW public.public_services IS
  'Public marketplace view of services — excludes commission_pct.';
GRANT SELECT ON public.public_professionals TO anon, authenticated;
GRANT SELECT ON public.public_services TO anon, authenticated;
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;