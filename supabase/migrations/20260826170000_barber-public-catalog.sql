-- Public catalog for provenance-reviewed pre-registrations.
-- Pre-registrations remain separate from tenants until an ownership-verified claim.

ALTER TABLE public.pre_registered_businesses
  ADD COLUMN IF NOT EXISTS neighborhood text,
  ADD COLUMN IF NOT EXISTS catalog_classification text NOT NULL DEFAULT 'NOT_REVIEWED',
  ADD COLUMN IF NOT EXISTS provenance_status text NOT NULL DEFAULT 'PENDING_REVIEW',
  ADD COLUMN IF NOT EXISTS catalog_visible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS seo_indexable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS catalog_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS catalog_reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS catalog_review_notes text,
  ADD COLUMN IF NOT EXISTS provenance_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS provenance_reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS removal_requested_at timestamptz;

DO $$ BEGIN
  ALTER TABLE public.pre_registered_businesses
    ADD CONSTRAINT pre_registered_businesses_catalog_classification_check
    CHECK (catalog_classification IN (
      'NOT_REVIEWED','READY_FOR_CATALOG','NEEDS_REVIEW','DUPLICATE','INVALID'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.pre_registered_businesses
    ADD CONSTRAINT pre_registered_businesses_provenance_status_check
    CHECK (provenance_status IN ('PENDING_REVIEW','APPROVED','REJECTED'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.pre_registered_businesses
    ADD CONSTRAINT pre_registered_businesses_catalog_visibility_check
    CHECK (
      NOT catalog_visible OR (
        catalog_classification='READY_FOR_CATALOG'
        AND provenance_status='APPROVED'
        AND status NOT IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED')
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.pre_registered_businesses
    ADD CONSTRAINT pre_registered_businesses_seo_indexable_check
    CHECK (
      NOT seo_indexable OR (
        catalog_visible
        AND length(btrim(name)) >= 3
        AND nullif(btrim(city),'') IS NOT NULL
        AND state ~ '^[A-Za-z]{2}$'
        AND identity_classification='UNIQUE'
        AND jsonb_typeof(services)='array'
        AND jsonb_array_length(services)>0
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_prb_catalog_page
  ON public.pre_registered_businesses(catalog_visible, state, city, neighborhood, name, id)
  WHERE catalog_visible=true;
CREATE INDEX IF NOT EXISTS idx_prb_catalog_seo
  ON public.pre_registered_businesses(seo_indexable, updated_at DESC)
  WHERE seo_indexable=true;
CREATE INDEX IF NOT EXISTS idx_prb_catalog_search
  ON public.pre_registered_businesses USING gin (
    to_tsvector('simple',
      coalesce(name,'') || ' ' || coalesce(address,'') || ' ' ||
      coalesce(neighborhood,'') || ' ' || coalesce(city,'') || ' ' ||
      coalesce(state,'') || ' ' || coalesce(services::text,'')
    )
  ) WHERE catalog_visible=true;

INSERT INTO storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
VALUES (
  'catalog-media',
  'catalog-media',
  false,
  10485760,
  ARRAY['image/jpeg','image/png','image/webp','image/avif']
)
ON CONFLICT (id) DO UPDATE SET
  public=false,
  file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

CREATE TABLE IF NOT EXISTS public.pre_registration_claim_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pre_registration_id uuid NOT NULL
    REFERENCES public.pre_registered_businesses(id) ON DELETE CASCADE,
  requester_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','IN_REVIEW','VERIFIED','REJECTED','CANCELLED','COMPLETED')),
  message text,
  verification_method text,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pre_registration_one_open_claim_request
  ON public.pre_registration_claim_requests(pre_registration_id, requester_id)
  WHERE status IN ('PENDING','IN_REVIEW','VERIFIED');
CREATE INDEX IF NOT EXISTS idx_prcr_admin_queue
  ON public.pre_registration_claim_requests(status, created_at);
ALTER TABLE public.pre_registration_claim_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "requesters read own catalog claims"
  ON public.pre_registration_claim_requests;
CREATE POLICY "requesters read own catalog claims"
  ON public.pre_registration_claim_requests FOR SELECT TO authenticated
  USING (requester_id=auth.uid() OR public.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS "requesters create own catalog claims"
  ON public.pre_registration_claim_requests;
CREATE POLICY "requesters create own catalog claims"
  ON public.pre_registration_claim_requests FOR INSERT TO authenticated
  WITH CHECK (requester_id=auth.uid());
DROP POLICY IF EXISTS "platform admins manage catalog claims"
  ON public.pre_registration_claim_requests;
CREATE POLICY "platform admins manage catalog claims"
  ON public.pre_registration_claim_requests FOR ALL TO authenticated
  USING (public.is_super_admin(auth.uid()))
  WITH CHECK (public.is_super_admin(auth.uid()));

REVOKE ALL ON public.pre_registration_claim_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.pre_registration_claim_requests TO authenticated;
GRANT ALL ON public.pre_registration_claim_requests TO service_role;

DROP TRIGGER IF EXISTS trg_prcr_updated_at ON public.pre_registration_claim_requests;
CREATE TRIGGER trg_prcr_updated_at
  BEFORE UPDATE ON public.pre_registration_claim_requests
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE VIEW public.barber_catalog_profiles
WITH (security_invoker=false, security_barrier=true) AS
SELECT
  p.id AS profile_id,
  p.id AS pre_registration_id,
  p.claimed_shop_id AS shop_id,
  p.slug,
  coalesce(s.name,p.name) AS name,
  coalesce(s.description,p.description) AS description,
  coalesce(s.address,p.address) AS address,
  p.neighborhood,
  coalesce(s.city,p.city) AS city,
  coalesce(s.state,p.state) AS state,
  CASE WHEN p.provenance_status='APPROVED' THEN coalesce(s.phone,p.phone) END AS phone,
  p.services,
  p.opening_hours,
  (
    SELECT item->>'storage_path'
    FROM jsonb_array_elements(p.media) item
    WHERE item->>'storage_path' IS NOT NULL
      AND item->>'storage_status' IN ('LOCAL_RECONCILED','READY')
      AND coalesce(item->>'license_status',item->>'provenance_status')='APPROVED'
      AND item->>'brand_review_status'='APPROVED_NO_THIRD_PARTY_BRAND'
      AND upper(coalesce(item->>'detected_brand','')) <> 'APPBARBER'
      AND lower(coalesce(item->>'storage_path','')) NOT LIKE '%appbarber%'
    LIMIT 1
  ) AS image_path,
  CASE
    WHEN p.claimed_shop_id IS NULL THEN 'UNCLAIMED'
    WHEN p.ownership_verified_at IS NOT NULL AND s.claim_status='claimed' THEN 'VERIFIED'
    ELSE 'CLAIMED'
  END AS claim_state,
  (p.status='PUBLISHED') AS published,
  (
    p.claimed_shop_id IS NOT NULL
    AND s.bookings_enabled=true
    AND s.marketplace_visible=true
    AND s.plan_status='active'
  ) AS booking_enabled,
  p.seo_indexable,
  'PRE_REGISTRATION'::text AS source_kind,
  greatest(p.updated_at,coalesce(s.updated_at,p.updated_at)) AS updated_at
FROM public.pre_registered_businesses p
LEFT JOIN public.shops s ON s.id=p.claimed_shop_id
WHERE p.catalog_visible=true
  AND p.catalog_classification='READY_FOR_CATALOG'
  AND p.provenance_status='APPROVED'
  AND p.status NOT IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED')
UNION ALL
SELECT
  s.id AS profile_id,
  NULL::uuid AS pre_registration_id,
  s.id AS shop_id,
  s.slug,
  s.name,
  s.description,
  s.address,
  NULL::text AS neighborhood,
  s.city,
  s.state,
  s.phone,
  coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'nome',svc.name,'categoria',svc.category,
      'valor_centavos',(svc.price*100)::bigint,
      'duracao_min',svc.duration_minutes
    ) ORDER BY svc.name)
    FROM public.services svc
    WHERE svc.shop_id=s.id AND svc.active=true AND svc.public_visible=true
  ),'[]'::jsonb) AS services,
  coalesce(s.business_hours,'{}'::jsonb) AS opening_hours,
  coalesce(s.cover_url,s.logo_url) AS image_path,
  'VERIFIED'::text AS claim_state,
  true AS published,
  s.bookings_enabled=true AS booking_enabled,
  true AS seo_indexable,
  'SHOP'::text AS source_kind,
  s.updated_at
FROM public.shops s
WHERE s.marketplace_visible=true
  AND s.plan_status='active'
  AND s.claim_status='claimed'
  AND s.business_type IN ('barbershop','barbearia','barber')
  AND NOT EXISTS (
    SELECT 1 FROM public.pre_registered_businesses p WHERE p.claimed_shop_id=s.id
  );

REVOKE ALL ON public.barber_catalog_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.barber_catalog_profiles TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search_barber_catalog(
  _query text DEFAULT NULL,
  _state text DEFAULT NULL,
  _city text DEFAULT NULL,
  _neighborhood text DEFAULT NULL,
  _service text DEFAULT NULL,
  _availability boolean DEFAULT NULL,
  _page integer DEFAULT 0,
  _page_size integer DEFAULT 24
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  WITH args AS (
    SELECT
      nullif(btrim(left(coalesce(_query,''),120)),'') AS query,
      nullif(upper(btrim(left(coalesce(_state,''),2))),'') AS state,
      nullif(btrim(left(coalesce(_city,''),100)),'') AS city,
      nullif(btrim(left(coalesce(_neighborhood,''),100)),'') AS neighborhood,
      nullif(btrim(left(coalesce(_service,''),100)),'') AS service,
      greatest(0,coalesce(_page,0)) AS page,
      least(48,greatest(1,coalesce(_page_size,24))) AS page_size
  ), filtered AS (
    SELECT p.*
    FROM public.barber_catalog_profiles p CROSS JOIN args a
    WHERE (a.query IS NULL OR
      to_tsvector('simple',
        coalesce(p.name,'') || ' ' || coalesce(p.address,'') || ' ' ||
        coalesce(p.neighborhood,'') || ' ' || coalesce(p.city,'') || ' ' ||
        coalesce(p.state,'') || ' ' || coalesce(p.services::text,'')
      ) @@ websearch_to_tsquery('simple',a.query)
    )
      AND (a.state IS NULL OR upper(p.state)=a.state)
      AND (a.city IS NULL OR p.city ILIKE a.city)
      AND (a.neighborhood IS NULL OR p.neighborhood ILIKE a.neighborhood)
      AND (a.service IS NULL OR p.services::text ILIKE '%' || a.service || '%')
      AND (_availability IS NULL OR p.booking_enabled=_availability)
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), paged AS (
    SELECT f.*
    FROM filtered f CROSS JOIN args a
    ORDER BY f.booking_enabled DESC, f.claim_state <> 'UNCLAIMED' DESC, f.name, f.profile_id
    OFFSET (SELECT page*page_size FROM args)
    LIMIT (SELECT page_size FROM args)
  )
  SELECT jsonb_build_object(
    'items',coalesce((SELECT jsonb_agg(to_jsonb(paged)) FROM paged),'[]'::jsonb),
    'total',(SELECT total FROM counted),
    'page',(SELECT page FROM args),
    'page_size',(SELECT page_size FROM args)
  );
$$;
REVOKE ALL ON FUNCTION public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog(text,text,text,text,text,boolean,integer,integer)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.barber_catalog_metrics()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT jsonb_build_object(
    'total_pre_registered',count(*),
    'ready_for_catalog',count(*) FILTER (WHERE catalog_classification='READY_FOR_CATALOG'),
    'visible_in_catalog',count(*) FILTER (WHERE catalog_visible),
    'seo_indexable',count(*) FILTER (WHERE seo_indexable),
    'needs_review',count(*) FILTER (
      WHERE catalog_classification IN ('NOT_REVIEWED','NEEDS_REVIEW')
         OR readiness IN ('NEEDS_REVIEW','INCOMPLETE')
    ),
    'duplicates',count(*) FILTER (
      WHERE catalog_classification='DUPLICATE'
         OR identity_classification IN ('EXACT_DUPLICATE','PROBABLE_DUPLICATE')
    ),
    'invalid',count(*) FILTER (
      WHERE catalog_classification='INVALID' OR readiness='INVALID' OR status='INVALID'
    ),
    'claim_ready',count(*) FILTER (
      WHERE catalog_classification='READY_FOR_CATALOG'
        AND provenance_status='APPROVED'
        AND status NOT IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED')
    ),
    'email_sent_real',(
      SELECT count(*) FROM public.activation_campaign_recipients
      WHERE status IN ('SENT','DELIVERED','OPENED','CLICKED','CLAIMED')
        AND campaign_id IN (SELECT id FROM public.activation_campaigns WHERE channel='EMAIL')
    ),
    'whatsapp_sent_real',(
      SELECT count(*) FROM public.activation_campaign_recipients
      WHERE status IN ('SENT','DELIVERED','OPENED','CLICKED','CLAIMED')
        AND campaign_id IN (SELECT id FROM public.activation_campaigns WHERE channel='WHATSAPP')
    )
  ) FROM public.pre_registered_businesses;
$$;
REVOKE ALL ON FUNCTION public.barber_catalog_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.barber_catalog_metrics() TO service_role;

-- Claim must preserve the catalog slug. A collision blocks the claim for review;
-- silently minting a second URL would break identity and SEO continuity.
CREATE OR REPLACE FUNCTION public.reserve_pre_registration_slug(_pre_registration_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_slug text;
BEGIN
  SELECT slug INTO v_slug FROM public.pre_registered_businesses
   WHERE id=_pre_registration_id FOR UPDATE;
  IF v_slug IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_slug,0));
  RETURN NOT EXISTS(SELECT 1 FROM public.shops WHERE slug=v_slug);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_pre_registration_slug(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_pre_registration_slug(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim(
  _token_hash text,
  _user_id uuid
) RETURNS TABLE(ok boolean, shop_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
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
    UPDATE public.pre_registration_claim_invites
       SET claim_started_at=coalesce(claim_started_at,now()) WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'ownership_verification_required'; RETURN;
  END IF;

  UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED'
   WHERE id=v_pre.id AND status IN ('INVITED','LINK_OPENED');

  IF NOT public.reserve_pre_registration_slug(v_pre.id) THEN
    RETURN QUERY SELECT false,NULL::uuid,'slug_conflict'; RETURN;
  END IF;

  INSERT INTO public.shops(
    owner_id,name,slug,phone,whatsapp,email,address,city,state,zip,description,
    latitude,longitude,plan,plan_status,trial_ends_at,marketplace_visible,
    source,import_id,source_platform,source_url,claim_status,claimed_at,
    needs_owner_review,payment_methods,amenities,bookings_enabled
  ) VALUES (
    _user_id,v_pre.name,v_pre.slug,v_pre.phone,v_pre.whatsapp_candidate,v_pre.email,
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
     SET status='USED',used_at=now(),used_by=_user_id WHERE id=v_inv.id;
  UPDATE public.pre_registration_claim_requests
     SET status='COMPLETED',reviewed_at=coalesce(reviewed_at,now())
   WHERE pre_registration_id=v_pre.id AND requester_id=_user_id
     AND status IN ('PENDING','IN_REVIEW','VERIFIED');
  INSERT INTO public.pre_registration_events(pre_registration_id,event_type,actor_id,metadata)
  VALUES(v_pre.id,'CLAIM_COMPLETED',_user_id,
    jsonb_build_object('shop_id',v_shop_id,'slug',v_pre.slug));

  RETURN QUERY SELECT true,v_shop_id,NULL::text;
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_pre_registration_claim(text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_pre_registration_claim(text,uuid) TO service_role;
