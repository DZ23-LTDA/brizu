-- DZ23 Barber pre-registration and activation lifecycle.
-- Prospects remain outside public.shops until an ownership-verified claim.

ALTER TABLE public.marketplace_imports
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS file_sha256 text,
  ADD COLUMN IF NOT EXISTS code_version text,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS unchanged_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS conflict_rows integer NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_imports_file_sha256_uniq
  ON public.marketplace_imports(file_sha256) WHERE file_sha256 IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.pre_registered_businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.marketplace_imports(id) ON DELETE RESTRICT,
  source text NOT NULL,
  source_url text NOT NULL,
  source_id text,
  slug text NOT NULL,
  status text NOT NULL DEFAULT 'IMPORTED' CHECK (status IN (
    'IMPORTED','READY_FOR_INVITE','INVITED','LINK_OPENED','CLAIM_STARTED','CLAIMED',
    'ONBOARDING','ACTIVE','PUBLISHED','INVALID','DUPLICATE','OPTED_OUT','EXPIRED','SUSPENDED'
  )),
  readiness text NOT NULL DEFAULT 'NEEDS_REVIEW'
    CHECK (readiness IN ('READY','NEEDS_REVIEW','INCOMPLETE','INVALID')),
  identity_classification text NOT NULL
    CHECK (identity_classification IN ('EXACT_DUPLICATE','PROBABLE_DUPLICATE','UNIQUE','NEEDS_REVIEW')),
  record_hash text NOT NULL CHECK (record_hash ~ '^[0-9a-f]{64}$'),
  name text NOT NULL,
  normalized_name text NOT NULL,
  legal_name text,
  cnpj text,
  phone text,
  phone_e164 text,
  whatsapp_candidate text,
  whatsapp_verified boolean NOT NULL DEFAULT false,
  email text,
  address text,
  zip text,
  city text,
  state text,
  latitude double precision,
  longitude double precision,
  description text,
  opening_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  payment_methods jsonb NOT NULL DEFAULT '[]'::jsonb,
  social_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  amenities jsonb NOT NULL DEFAULT '[]'::jsonb,
  services jsonb NOT NULL DEFAULT '[]'::jsonb,
  professionals jsonb NOT NULL DEFAULT '[]'::jsonb,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  needs_owner_review boolean NOT NULL DEFAULT true,
  ownership_verified_at timestamptz,
  ownership_verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ownership_verification_method text,
  claimed_shop_id uuid UNIQUE REFERENCES public.shops(id) ON DELETE RESTRICT,
  claimed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  claimed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source, source_url)
);

CREATE INDEX IF NOT EXISTS idx_prb_import ON public.pre_registered_businesses(import_id);
CREATE INDEX IF NOT EXISTS idx_prb_status_readiness ON public.pre_registered_businesses(status, readiness);
CREATE INDEX IF NOT EXISTS idx_prb_location ON public.pre_registered_businesses(state, city);
CREATE INDEX IF NOT EXISTS idx_prb_phone ON public.pre_registered_businesses(phone_e164)
  WHERE phone_e164 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_prb_search ON public.pre_registered_businesses
  USING gin (to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(address,'') || ' ' || coalesce(city,'')));

CREATE TABLE IF NOT EXISTS public.pre_registration_claim_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_registration_id uuid NOT NULL REFERENCES public.pre_registered_businesses(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','USED','EXPIRED','REVOKED')),
  expires_at timestamptz NOT NULL,
  opened_at timestamptz,
  claim_started_at timestamptz,
  used_at timestamptz,
  used_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS pre_registration_one_active_invite
  ON public.pre_registration_claim_invites(pre_registration_id) WHERE status='ACTIVE';
CREATE INDEX IF NOT EXISTS idx_prci_expires ON public.pre_registration_claim_invites(expires_at)
  WHERE status='ACTIVE';

CREATE TABLE IF NOT EXISTS public.pre_registration_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pre_registration_id uuid NOT NULL REFERENCES public.pre_registered_businesses(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pre_registration_events_timeline
  ON public.pre_registration_events(pre_registration_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.activation_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('EMAIL','WHATSAPP')),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','READY','SCHEDULED','RUNNING','PAUSED','COMPLETED','CANCELLED')),
  send_enabled boolean NOT NULL DEFAULT false,
  scheduled_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.activation_campaign_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.activation_campaigns(id) ON DELETE CASCADE,
  pre_registration_id uuid NOT NULL REFERENCES public.pre_registered_businesses(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'NOT_QUEUED' CHECK (status IN (
    'NOT_QUEUED','QUEUED','SENT','DELIVERED','OPENED','CLICKED','CLAIMED','FAILED','OPTED_OUT'
  )),
  provider_message_id text,
  failure_code text,
  sent_at timestamptz,
  delivered_at timestamptz,
  opened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(campaign_id, pre_registration_id)
);

CREATE INDEX IF NOT EXISTS idx_activation_recipients_campaign_status
  ON public.activation_campaign_recipients(campaign_id, status);

ALTER TABLE public.pre_registered_businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pre_registration_claim_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pre_registration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activation_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activation_campaign_recipients ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "platform admins manage pre registrations" ON public.pre_registered_businesses;
CREATE POLICY "platform admins manage pre registrations" ON public.pre_registered_businesses
  FOR ALL TO authenticated USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS "platform admins manage prereg invites" ON public.pre_registration_claim_invites;
CREATE POLICY "platform admins manage prereg invites" ON public.pre_registration_claim_invites
  FOR ALL TO authenticated USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS "platform admins read prereg events" ON public.pre_registration_events;
CREATE POLICY "platform admins read prereg events" ON public.pre_registration_events
  FOR SELECT TO authenticated USING (public.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS "platform admins manage activation campaigns" ON public.activation_campaigns;
CREATE POLICY "platform admins manage activation campaigns" ON public.activation_campaigns
  FOR ALL TO authenticated USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS "platform admins manage activation recipients" ON public.activation_campaign_recipients;
CREATE POLICY "platform admins manage activation recipients" ON public.activation_campaign_recipients
  FOR ALL TO authenticated USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.pre_registered_businesses,
  public.pre_registration_claim_invites, public.pre_registration_events,
  public.activation_campaigns, public.activation_campaign_recipients TO authenticated;
GRANT ALL ON public.pre_registered_businesses, public.pre_registration_claim_invites,
  public.pre_registration_events, public.activation_campaigns,
  public.activation_campaign_recipients TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.pre_registration_events_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.guard_activation_campaign_send()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.send_enabled OR NEW.status IN ('SCHEDULED','RUNNING') THEN
    IF coalesce(current_setting('app.activation_campaign_send_enabled', true), 'false') <> 'true' THEN
      RAISE EXCEPTION 'activation_campaign_send_disabled';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_activation_campaign_send ON public.activation_campaigns;
CREATE TRIGGER trg_guard_activation_campaign_send
  BEFORE INSERT OR UPDATE ON public.activation_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.guard_activation_campaign_send();

CREATE OR REPLACE FUNCTION public.audit_pre_registration_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO public.pre_registration_events(pre_registration_id,event_type,to_status)
    VALUES(NEW.id,'IMPORTED',NEW.status);
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.pre_registration_events(pre_registration_id,event_type,from_status,to_status)
    VALUES(NEW.id,'STATUS_CHANGED',OLD.status,NEW.status);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_pre_registration_transition()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF NOT (
    (OLD.status='IMPORTED' AND NEW.status IN ('READY_FOR_INVITE','INVALID','DUPLICATE','SUSPENDED')) OR
    (OLD.status='READY_FOR_INVITE' AND NEW.status IN ('INVITED','INVALID','DUPLICATE','OPTED_OUT','SUSPENDED')) OR
    (OLD.status='INVITED' AND NEW.status IN ('READY_FOR_INVITE','LINK_OPENED','CLAIM_STARTED','EXPIRED','OPTED_OUT','SUSPENDED')) OR
    (OLD.status='LINK_OPENED' AND NEW.status IN ('READY_FOR_INVITE','CLAIM_STARTED','EXPIRED','OPTED_OUT','SUSPENDED')) OR
    (OLD.status='CLAIM_STARTED' AND NEW.status IN ('READY_FOR_INVITE','CLAIMED','EXPIRED','OPTED_OUT','SUSPENDED')) OR
    (OLD.status='CLAIMED' AND NEW.status IN ('ONBOARDING','SUSPENDED')) OR
    (OLD.status='ONBOARDING' AND NEW.status IN ('ACTIVE','SUSPENDED')) OR
    (OLD.status='ACTIVE' AND NEW.status IN ('PUBLISHED','SUSPENDED')) OR
    (OLD.status='PUBLISHED' AND NEW.status IN ('ACTIVE','SUSPENDED')) OR
    (OLD.status='EXPIRED' AND NEW.status IN ('READY_FOR_INVITE','OPTED_OUT','SUSPENDED')) OR
    (OLD.status='SUSPENDED' AND NEW.status IN ('READY_FOR_INVITE','OPTED_OUT','INVALID'))
  ) THEN
    RAISE EXCEPTION 'invalid_pre_registration_transition:%->%', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_pre_registration_transition ON public.pre_registered_businesses;
CREATE TRIGGER trg_validate_pre_registration_transition
  BEFORE UPDATE OF status ON public.pre_registered_businesses
  FOR EACH ROW EXECUTE FUNCTION public.validate_pre_registration_transition();

DROP TRIGGER IF EXISTS trg_audit_pre_registration_status ON public.pre_registered_businesses;
CREATE TRIGGER trg_audit_pre_registration_status
  AFTER INSERT OR UPDATE OF status ON public.pre_registered_businesses
  FOR EACH ROW EXECUTE FUNCTION public.audit_pre_registration_status();

DROP TRIGGER IF EXISTS trg_prb_updated_at ON public.pre_registered_businesses;
CREATE TRIGGER trg_prb_updated_at BEFORE UPDATE ON public.pre_registered_businesses
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS trg_prci_updated_at ON public.pre_registration_claim_invites;
CREATE TRIGGER trg_prci_updated_at BEFORE UPDATE ON public.pre_registration_claim_invites
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS trg_activation_campaigns_updated_at ON public.activation_campaigns;
CREATE TRIGGER trg_activation_campaigns_updated_at BEFORE UPDATE ON public.activation_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS trg_activation_recipients_updated_at ON public.activation_campaign_recipients;
CREATE TRIGGER trg_activation_recipients_updated_at BEFORE UPDATE ON public.activation_campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim(
  _token_hash text,
  _user_id uuid
) RETURNS TABLE(ok boolean, shop_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
  v_slug text;
BEGIN
  SELECT * INTO v_inv FROM public.pre_registration_claim_invites
   WHERE token_hash=_token_hash FOR UPDATE;
  IF v_inv.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'invite_not_found'; RETURN; END IF;
  IF v_inv.status <> 'ACTIVE' THEN RETURN QUERY SELECT false,NULL::uuid,'invite_inactive'; RETURN; END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.pre_registration_claim_invites SET status='EXPIRED' WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'invite_expired'; RETURN;
  END IF;

  SELECT * INTO v_pre FROM public.pre_registered_businesses
   WHERE id=v_inv.pre_registration_id FOR UPDATE;
  IF v_pre.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'pre_registration_not_found'; RETURN; END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED','ONBOARDING','ACTIVE','PUBLISHED') THEN
    RETURN QUERY SELECT false,v_pre.claimed_shop_id,'already_claimed'; RETURN;
  END IF;
  IF v_pre.status IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED') THEN
    RETURN QUERY SELECT false,NULL::uuid,'pre_registration_ineligible'; RETURN;
  END IF;
  IF v_pre.ownership_verified_at IS NULL THEN
    UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED' WHERE id=v_pre.id;
    UPDATE public.pre_registration_claim_invites SET claim_started_at=coalesce(claim_started_at,now()) WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'ownership_verification_required'; RETURN;
  END IF;

  UPDATE public.pre_registered_businesses
     SET status='CLAIM_STARTED'
   WHERE id=v_pre.id AND status IN ('INVITED','LINK_OPENED');

  v_slug := v_pre.slug;
  IF EXISTS(SELECT 1 FROM public.shops WHERE slug=v_slug) THEN
    v_slug := left(v_slug,51)||'-'||substr(replace(v_pre.id::text,'-',''),1,8);
  END IF;

  INSERT INTO public.shops(
    owner_id,name,slug,phone,whatsapp,email,address,city,state,zip,description,
    latitude,longitude,plan,plan_status,trial_ends_at,marketplace_visible,
    source,import_id,source_platform,source_url,claim_status,claimed_at,
    needs_owner_review,payment_methods,amenities,bookings_enabled
  ) VALUES (
    _user_id,v_pre.name,v_slug,v_pre.phone,v_pre.whatsapp_candidate,v_pre.email,
    v_pre.address,v_pre.city,v_pre.state,v_pre.zip,v_pre.description,
    v_pre.latitude,v_pre.longitude,'free','active',now()+interval '14 days',false,
    'pre_registration',v_pre.import_id,v_pre.source,v_pre.source_url,'claimed',now(),
    true,
    ARRAY(SELECT jsonb_array_elements_text(v_pre.payment_methods)),
    v_pre.amenities,false
  ) RETURNING id INTO v_shop_id;

  INSERT INTO public.shop_members(shop_id,user_id,role)
  VALUES(v_shop_id,_user_id,'owner')
  ON CONFLICT ON CONSTRAINT shop_members_shop_id_user_id_key DO NOTHING;

  INSERT INTO public.services(shop_id,name,category,price,duration_minutes,active,public_visible)
  SELECT v_shop_id,
    left(trim(s.item->>'nome'),120),
    nullif(left(trim(coalesce(s.item->>'categoria','')),120),''),
    greatest(0,coalesce((s.item->>'valor_centavos')::numeric/100,0)),
    CASE WHEN coalesce((s.item->>'duracao_min')::integer,0)>0
         THEN (s.item->>'duracao_min')::integer ELSE 30 END,
    true,false
  FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY AS s(item,ord)
  WHERE nullif(trim(s.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY p(item,ord)
      WHERE p.ord<s.ord AND lower(trim(p.item->>'nome'))=lower(trim(s.item->>'nome'))
    );

  INSERT INTO public.professionals(shop_id,name,photo_url,active)
  SELECT v_shop_id,left(trim(p.item->>'nome'),120),nullif(p.item->>'storage_path',''),true
  FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY AS p(item,ord)
  WHERE nullif(trim(p.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY q(item,ord)
      WHERE q.ord<p.ord AND lower(trim(q.item->>'nome'))=lower(trim(p.item->>'nome'))
    );

  UPDATE public.pre_registered_businesses
     SET status='CLAIMED',claimed_shop_id=v_shop_id,claimed_by=_user_id,claimed_at=now()
   WHERE id=v_pre.id;
  UPDATE public.pre_registration_claim_invites
     SET status='USED',used_at=now(),used_by=_user_id
   WHERE id=v_inv.id;
  INSERT INTO public.pre_registration_events(pre_registration_id,event_type,actor_id,metadata)
  VALUES(v_pre.id,'CLAIM_COMPLETED',_user_id,jsonb_build_object('shop_id',v_shop_id));

  RETURN QUERY SELECT true,v_shop_id,NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_pre_registration_claim(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_pre_registration_claim(text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.expire_pre_registration_invites()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_count integer;
BEGIN
  WITH expired AS (
    UPDATE public.pre_registration_claim_invites SET status='EXPIRED'
     WHERE status='ACTIVE' AND expires_at<=now() RETURNING pre_registration_id
  )
  SELECT count(*) INTO v_count FROM expired;
  UPDATE public.pre_registered_businesses p SET status='EXPIRED'
   WHERE p.status IN ('INVITED','LINK_OPENED','CLAIM_STARTED')
     AND NOT EXISTS(SELECT 1 FROM public.pre_registration_claim_invites i
                    WHERE i.pre_registration_id=p.id AND i.status='ACTIVE');
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_pre_registration_invites() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_pre_registration_invites() TO service_role;

CREATE OR REPLACE FUNCTION public.pre_registration_metrics()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT jsonb_build_object(
    'total', count(*),
    'ready_for_invite', count(*) FILTER (WHERE status='READY_FOR_INVITE' AND readiness='READY'),
    'invited', count(*) FILTER (WHERE status IN ('INVITED','LINK_OPENED','CLAIM_STARTED')),
    'opened', count(*) FILTER (WHERE status IN ('LINK_OPENED','CLAIM_STARTED')),
    'claimed', count(*) FILTER (WHERE status IN ('CLAIMED','ONBOARDING','ACTIVE','PUBLISHED')),
    'active', count(*) FILTER (WHERE status IN ('ACTIVE','PUBLISHED')),
    'published', count(*) FILTER (WHERE status='PUBLISHED'),
    'invalid', count(*) FILTER (WHERE status='INVALID'),
    'duplicates', count(*) FILTER (WHERE identity_classification IN ('EXACT_DUPLICATE','PROBABLE_DUPLICATE')),
    'needs_review', count(*) FILTER (WHERE readiness='NEEDS_REVIEW'),
    'incomplete', count(*) FILTER (WHERE readiness='INCOMPLETE'),
    'opted_out', count(*) FILTER (WHERE status='OPTED_OUT'),
    'campaign_send_enabled', false
  ) FROM public.pre_registered_businesses;
$$;

REVOKE ALL ON FUNCTION public.pre_registration_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pre_registration_metrics() TO service_role;
