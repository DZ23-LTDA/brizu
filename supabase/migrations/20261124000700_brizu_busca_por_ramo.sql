-- =============================================================================
-- BRIZU — BUSCA PELO RAMO DA EMPRESA
--
-- A busca da vitrine (search_barber_catalog / _nearby) procurava só no nome,
-- endereço, cidade e serviços. Uma academia sem serviço chamado "pilates" não
-- aparecia ao buscar "Pilates". Agora o texto de busca inclui o ramo da empresa
-- com sinônimos (brizu_ramos_texto). O catálogo ganha a coluna ramos no FIM das
-- três visões (CREATE OR REPLACE mantém colunas e permissões). Pré-cadastros do
-- catálogo são de barbearias (vertical BARBER): ramo 'barbearia'.
-- A lista de sinônimos é a mesma ideia de src/lib/ramos.ts (teste confere os ids).
-- A busca usa o dicionário 'simple' (não tira acento): palavra acentuada vai com e
-- sem acento. public.barber_catalog_profiles (visão legada, só service_role) não
-- ganha ramos: as buscas usam as visões *_scoped. (Revisão do Codex.)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.brizu_ramos_texto(_ramos text[])
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path TO 'pg_catalog'
  AS $$
  SELECT coalesce(string_agg(
    CASE r
      WHEN 'barbearia' THEN 'barbearia barbeiro barba corte masculino visagismo'
      WHEN 'salao' THEN 'salão salao cabelo cabeleireiro cabeleireira corte escova coloração coloracao'
      WHEN 'nails' THEN 'unhas unha manicure pedicure esmaltação esmaltacao gel nail'
      WHEN 'cilios' THEN 'cílios cilios sobrancelha sobrancelhas lash brow design'
      WHEN 'estetica' THEN 'estética estetica spa facial corporal limpeza de pele drenagem'
      WHEN 'tattoo' THEN 'tattoo tatuagem tatuador piercing'
      WHEN 'massagem' THEN 'massagem massoterapia relaxante bem-estar bem estar'
      WHEN 'maquiagem' THEN 'maquiagem make maquiador maquiadora noiva'
      WHEN 'depilacao' THEN 'depilação depilacao cera laser'
      WHEN 'micro' THEN 'micropigmentação micropigmentacao sobrancelha lábios labios'
      WHEN 'clinica' THEN 'clínica clinica harmonização harmonizacao estética estetica avançada avancada botox'
      WHEN 'podologia' THEN 'podologia podólogo podologo pés pes unha encravada'
      WHEN 'bronze' THEN 'bronzeamento bronze'
      WHEN 'academia' THEN 'academia pilates yoga ioga personal trainer musculação musculacao funcional treino crossfit'
      WHEN 'aulas' THEN 'aulas aula dança danca lutas luta jiu-jitsu muay thai boxe meditação meditacao hidroginástica hidroginastica natação natacao'
      WHEN 'holistico' THEN 'terapias integrativas terapia reiki acupuntura aromaterapia reflexologia holística holistica'
      WHEN 'cursos' THEN 'cursos curso escola escola de beleza workshop formação formacao'
      ELSE r
    END, ' '), '')
  FROM unnest(coalesce(_ramos, ARRAY[]::text[])) AS r
$$;

COMMENT ON FUNCTION public.brizu_ramos_texto(text[]) IS
  'Brizu: palavras de busca (nome + sinônimos) dos ramos de uma empresa.';

REVOKE ALL ON FUNCTION public.brizu_ramos_texto(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.brizu_ramos_texto(text[]) TO anon, authenticated, service_role;

CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
    COALESCE(s.description, p.description) AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.services
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.opening_hours
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
    ( SELECT (item.value ->> 'storage_path'::text)
           FROM jsonb_array_elements(p.media) item(value)
          WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
         LIMIT 1) AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
    COALESCE(s.latitude, p.latitude) AS latitude,
    COALESCE(s.longitude, p.longitude) AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text)), 'specialty', COALESCE((item.value ->> 'specialty'::text), (item.value ->> 'especialidade'::text)))) AS jsonb_agg
               FROM jsonb_array_elements(p.professionals) item(value)
              WHERE (NULLIF(btrim(COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text))), ''::text) IS NOT NULL)), '[]'::jsonb)
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.payment_methods
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.amenities
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.social_links
            ELSE '[]'::jsonb
        END AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos
   FROM (public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
UNION ALL
 SELECT s.id AS profile_id,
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
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos
   FROM public.shops s
  WHERE ((s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles_scoped WITH (security_barrier='true') AS
 SELECT profile.profile_id,
    profile.pre_registration_id,
    profile.shop_id,
    profile.slug,
    profile.name,
    profile.description,
    profile.address,
    profile.neighborhood,
    profile.city,
    profile.state,
    profile.phone,
    profile.services,
    profile.opening_hours,
    profile.image_path,
    profile.claim_state,
    profile.published,
    profile.booking_enabled,
    profile.seo_indexable,
    profile.source_kind,
    profile.updated_at,
    profile.latitude,
    profile.longitude,
    profile.professionals,
    profile.payment_methods,
    profile.amenities,
    profile.social_links,
    profile.instagram_url,
    profile.facebook_url,
    profile.tiktok_url,
    profile.website_url,
    profile.ramos
   FROM (dz23_public_projection.barber_catalog_profiles profile
     LEFT JOIN public.pre_registered_businesses preregistration ON ((preregistration.id = profile.pre_registration_id)))
  WHERE (((preregistration.id IS NULL) OR (preregistration.vertical = 'BARBER'::text)) AND ((profile.shop_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.shops public_shop
          WHERE ((public_shop.id = profile.shop_id) AND (public_shop.marketplace_visible = true) AND (public_shop.plan_status = 'active'::text) AND (public_shop.claim_status = 'claimed'::text))))));

CREATE OR REPLACE VIEW public.barber_catalog_profiles_scoped WITH (security_invoker='true', security_barrier='true') AS
 SELECT profile_id,
    pre_registration_id,
    shop_id,
    slug,
    name,
    description,
    address,
    neighborhood,
    city,
    state,
    phone,
    services,
    opening_hours,
    image_path,
    claim_state,
    published,
    booking_enabled,
    seo_indexable,
    source_kind,
    updated_at,
    latitude,
    longitude,
    professionals,
    payment_methods,
    amenities,
    social_links,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    ramos
   FROM dz23_public_projection.barber_catalog_profiles_scoped;

CREATE OR REPLACE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  WITH args AS (
    SELECT
      nullif(btrim(left(coalesce(_query, ''), 120)), '') AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      nullif(btrim(left(coalesce(_city, ''), 100)), '') AS city,
      nullif(btrim(left(coalesce(_neighborhood, ''), 100)), '') AS neighborhood,
      nullif(btrim(left(coalesce(_service, ''), 100)), '') AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      least(48, greatest(1, coalesce(_page_size, 24))) AS page_size
  ), filtered AS (
    SELECT profile.*
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      to_tsvector(
        'simple',
        coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
        coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
        coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
        public.brizu_ramos_texto(profile.ramos)
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (args.city IS NULL OR profile.city ILIKE args.city)
      AND (args.neighborhood IS NULL OR profile.neighborhood ILIKE args.neighborhood)
      AND (args.service IS NULL OR profile.services::text ILIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), paged AS (
    SELECT filtered.*
    FROM filtered
    CROSS JOIN args
    ORDER BY
      filtered.booking_enabled DESC,
      filtered.claim_state <> 'UNCLAIMED' DESC,
      filtered.name,
      filtered.profile_id
    OFFSET (SELECT page * page_size FROM args)
    LIMIT (SELECT page_size FROM args)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)) FROM paged), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', (SELECT page_size FROM args)
  );
$$;


CREATE OR REPLACE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH args AS (
    SELECT
      nullif(btrim(left(coalesce(_query, ''), 120)), '') AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      nullif(btrim(left(coalesce(_city, ''), 100)), '') AS city,
      nullif(btrim(left(coalesce(_neighborhood, ''), 100)), '') AS neighborhood,
      nullif(btrim(left(coalesce(_service, ''), 100)), '') AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      least(48, greatest(1, coalesce(_page_size, 24))) AS page_size,
      CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END AS latitude,
      CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END AS longitude,
      least(100, greatest(1, coalesce(_radius_km, 100))) AS radius_km
  ), with_distance AS (
    SELECT profile.*,
      CASE
        WHEN args.latitude IS NULL OR args.longitude IS NULL
          OR profile.latitude IS NULL OR profile.longitude IS NULL THEN NULL::double precision
        ELSE 6371 * acos(least(1, greatest(-1,
          cos(radians(args.latitude)) * cos(radians(profile.latitude)) *
          cos(radians(profile.longitude) - radians(args.longitude)) +
          sin(radians(args.latitude)) * sin(radians(profile.latitude))
        )))
      END AS distance_km
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
  ), filtered AS (
    SELECT profile.*
    FROM with_distance profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      to_tsvector(
        'simple',
        coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
        coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
        coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
        public.brizu_ramos_texto(profile.ramos)
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (args.city IS NULL OR profile.city ILIKE args.city)
      AND (args.neighborhood IS NULL OR profile.neighborhood ILIKE args.neighborhood)
      AND (args.service IS NULL OR profile.services::text ILIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (args.latitude IS NULL OR args.longitude IS NULL OR profile.distance_km <= args.radius_km)
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), paged AS (
    SELECT filtered.*
    FROM filtered
    CROSS JOIN args
    ORDER BY
      CASE WHEN args.latitude IS NOT NULL AND args.longitude IS NOT NULL
        THEN filtered.distance_km END ASC NULLS LAST,
      filtered.booking_enabled DESC,
      filtered.claim_state <> 'UNCLAIMED' DESC,
      filtered.name,
      filtered.profile_id
    OFFSET (SELECT page * page_size FROM args)
    LIMIT (SELECT page_size FROM args)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)) FROM paged), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', (SELECT page_size FROM args)
  );
$$;

