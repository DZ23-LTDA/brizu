ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS business_type text NOT NULL DEFAULT 'barbearia' CHECK (business_type IN ('barbearia','salao','estetica'));
CREATE INDEX IF NOT EXISTS idx_shops_business_type ON public.shops(business_type);
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_id text NOT NULL DEFAULT 'alloy';
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_provider text NOT NULL DEFAULT 'lovable';
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS review_request_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_appointments_review_pending ON public.appointments(status, starts_at) WHERE status = 'completed' AND review_request_sent_at IS NULL;
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (
    professional_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status NOT IN ('canceled','no_show'));
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS preferred_professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL;
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS auth_user_id UUID;
CREATE OR REPLACE FUNCTION public.book_appointment_safe(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _price numeric,
  _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text;
    RETURN;
  END IF;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', _price, _notes)
  RETURNING id INTO _id;
  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION WHEN unique_violation OR exclusion_violation THEN
  RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
END;
$$;
GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.suggest_alternative_professionals(
  _shop_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _exclude_professional uuid DEFAULT NULL
) RETURNS TABLE(professional_id uuid, professional_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT p.id, p.name
  FROM public.professionals p
  WHERE p.shop_id = _shop_id
    AND p.active = true
    AND (_exclude_professional IS NULL OR p.id <> _exclude_professional)
    AND NOT EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.professional_id = p.id
        AND a.status NOT IN ('canceled','no_show')
        AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks b
      WHERE b.shop_id = _shop_id
        AND (b.professional_id IS NULL OR b.professional_id = p.id)
        AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )
  ORDER BY p.name;
$$;
GRANT EXECUTE ON FUNCTION public.suggest_alternative_professionals(uuid,timestamptz,timestamptz,uuid) TO authenticated, anon, service_role;
ALTER TABLE public.appointments REPLICA IDENTITY FULL;
ALTER TABLE public.barber_schedule_blocks REPLICA IDENTITY FULL;
DO $$ BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.barber_schedule_blocks; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ai_voice_mode text NOT NULL DEFAULT 'auto'
    CHECK (ai_voice_mode IN ('auto','audio_only','text_only','audio_plus_text')),
  ADD COLUMN IF NOT EXISTS ai_voice_profile text NOT NULL DEFAULT 'moderna'
    CHECK (ai_voice_profile IN ('premium','moderna','tradicional'));
CREATE OR REPLACE FUNCTION public.bump_wa_conversation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _preview text;
BEGIN
  _preview := COALESCE(NEW.body, '[mídia]');
  _preview := regexp_replace(_preview, '^\s*🎙️\s*', '');
  IF length(_preview) = 0 THEN _preview := '[áudio]'; END IF;
  UPDATE public.whatsapp_conversations
  SET last_message_at = NEW.created_at,
      last_message_preview = LEFT(_preview, 120),
      unread_count = CASE WHEN NEW.direction = 'inbound' THEN unread_count + 1 ELSE unread_count END,
      updated_at = now()
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.increment_blog_post_views(_slug text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  UPDATE public.blog_posts
     SET views_count = views_count + 1
   WHERE slug = _slug AND status = 'published';
$$;
GRANT EXECUTE ON FUNCTION public.increment_blog_post_views(text) TO anon, authenticated;
ALTER TYPE public.member_role  ADD VALUE IF NOT EXISTS 'manager';
ALTER TYPE public.member_role  ADD VALUE IF NOT EXISTS 'reception';
CREATE OR REPLACE FUNCTION public.create_shop_with_owner(
  _name TEXT, _slug TEXT, _phone TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _shop_id UUID; _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  INSERT INTO public.shops (owner_id, name, slug, phone)
  VALUES (_uid, _name, _slug, _phone) RETURNING id INTO _shop_id;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _uid, 'owner');
  INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id);
  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;
  RETURN _shop_id;
END;
$$;
CREATE INDEX IF NOT EXISTS clients_auth_user_idx ON public.clients(auth_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS clients_shop_auth_user_uniq
  ON public.clients(shop_id, auth_user_id) WHERE auth_user_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public.link_clients_to_auth_user(
  _user_id UUID, _email TEXT, _phone TEXT
) RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _n INT;
BEGIN
  UPDATE public.clients c
     SET auth_user_id = _user_id, updated_at = now()
   WHERE c.auth_user_id IS NULL
     AND (
       (_email IS NOT NULL AND lower(c.email) = lower(_email))
       OR (_phone IS NOT NULL AND regexp_replace(coalesce(c.phone,''),'\D','','g')
            = regexp_replace(coalesce(_phone,''),'\D','','g')
           AND coalesce(_phone,'') <> '')
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.clients c2
        WHERE c2.shop_id = c.shop_id AND c2.auth_user_id = _user_id
     );
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.link_clients_to_auth_user(uuid,text,text) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.link_my_client_records()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid UUID := auth.uid(); _email TEXT; _phone TEXT;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT email, raw_user_meta_data ->> 'phone' INTO _email, _phone FROM auth.users WHERE id = _uid;
  RETURN public.link_clients_to_auth_user(_uid, _email, _phone);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.link_my_client_records() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_my_client_records() TO authenticated;
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _phone TEXT;
BEGIN
  _phone := NEW.raw_user_meta_data ->> 'phone';
  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    _phone,
    NEW.raw_user_meta_data ->> 'avatar_url'
  ) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'customer') ON CONFLICT DO NOTHING;
  IF lower(NEW.email) = 'zodyprado@gmail.com' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin') ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.link_clients_to_auth_user(NEW.id, NEW.email, _phone);
  RETURN NEW;
END;
$$;
INSERT INTO public.user_roles (user_id, role)
SELECT user_id, 'user'::public.app_role FROM public.user_roles WHERE role = 'professional'
ON CONFLICT DO NOTHING;
DELETE FROM public.user_roles WHERE role = 'professional';
DROP FUNCTION IF EXISTS public.has_role(uuid, public.app_role) CASCADE;
DROP FUNCTION IF EXISTS public.get_primary_role(uuid) CASCADE;
ALTER TYPE public.app_role RENAME TO app_role_old;
CREATE TYPE public.app_role AS ENUM ('super_admin','owner','admin','manager','reception','customer','user');
ALTER TABLE public.user_roles
  ALTER COLUMN role TYPE public.app_role USING role::text::public.app_role;
DROP TYPE public.app_role_old;
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
$$;
CREATE OR REPLACE FUNCTION public.get_primary_role(_user_id uuid)
RETURNS public.app_role LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM public.user_roles
  WHERE user_id = _user_id
  ORDER BY CASE role::text
    WHEN 'super_admin' THEN 1
    WHEN 'owner' THEN 2
    WHEN 'admin' THEN 3
    WHEN 'manager' THEN 4
    WHEN 'reception' THEN 5
    WHEN 'customer' THEN 6
    WHEN 'user' THEN 7
    ELSE 99
  END
  LIMIT 1
$$;
CREATE POLICY "Admins manage categories" ON public.blog_categories
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins manage tags" ON public.blog_tags
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins read all posts" ON public.blog_posts
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins manage posts" ON public.blog_posts
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins manage post-tags" ON public.blog_post_tags
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins read subscribers" ON public.newsletter_subscribers
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins manage subscribers" ON public.newsletter_subscribers
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins read demos" ON public.demo_requests
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Admins manage demos" ON public.demo_requests
  FOR ALL TO authenticated
  USING (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'admin'::app_role) OR has_role(auth.uid(),'owner'::app_role) OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "super_admin reads overrides" ON public.subscription_overrides
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "super_admin inserts overrides" ON public.subscription_overrides
  FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(),'super_admin'::app_role) AND granted_by = auth.uid());
CREATE POLICY "super_admin updates overrides" ON public.subscription_overrides
  FOR UPDATE TO authenticated
  USING (has_role(auth.uid(),'super_admin'::app_role))
  WITH CHECK (has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "sofia_audit_own_select" ON public.sofia_audit_log
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_role(auth.uid(),'super_admin'::app_role));
CREATE POLICY "Owner reads own asaas subs" ON public.asaas_subscriptions
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR has_role(auth.uid(),'super_admin'::app_role));
CREATE TABLE IF NOT EXISTS public.wa_otp_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  consumed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '10 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_otp_codes_phone_idx ON public.wa_otp_codes (phone, created_at DESC);
GRANT ALL ON public.wa_otp_codes TO service_role;
ALTER TABLE public.wa_otp_codes ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE VIEW public.customer_360 AS
SELECT
  c.id AS client_id,
  c.shop_id,
  c.name,
  c.phone,
  c.email,
  c.auth_user_id,
  c.reliability_score,
  c.total_completed,
  c.total_no_shows,
  c.total_canceled,
  COALESCE(la.points, 0) AS loyalty_points,
  COALESCE(la.cashback_cents, 0) AS loyalty_cashback_cents,
  (SELECT COUNT(*) FROM public.appointments a WHERE a.client_id = c.id) AS appointments_total,
  (SELECT MAX(a.starts_at) FROM public.appointments a WHERE a.client_id = c.id AND a.status = 'completed') AS last_visit_at,
  (SELECT COUNT(*) FROM public.whatsapp_conversations w WHERE w.client_id = c.id) AS conversations_total,
  (SELECT MAX(w.last_message_at) FROM public.whatsapp_conversations w WHERE w.client_id = c.id) AS last_message_at,
  (SELECT AVG(r.rating)::numeric(3,2) FROM public.shop_reviews r WHERE r.shop_id = c.shop_id AND r.user_id = c.auth_user_id) AS avg_review_rating,
  (SELECT a.professional_id FROM public.appointments a
     WHERE a.client_id = c.id AND a.status = 'completed'
     GROUP BY a.professional_id ORDER BY COUNT(*) DESC LIMIT 1) AS favorite_professional_id,
  (SELECT a.service_id FROM public.appointments a
     WHERE a.client_id = c.id AND a.status = 'completed'
     GROUP BY a.service_id ORDER BY COUNT(*) DESC LIMIT 1) AS favorite_service_id
FROM public.clients c
LEFT JOIN public.loyalty_accounts la ON la.client_id = c.id AND la.shop_id = c.shop_id;
GRANT SELECT ON public.customer_360 TO authenticated;
GRANT SELECT ON public.customer_360 TO service_role;
ALTER VIEW public.customer_360 SET (security_invoker = true);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notification_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;