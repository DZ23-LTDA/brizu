-- ============================================================================
-- Catálogo público do Barber: o ramo de PRÉ-CADASTRO não filtrava vertical.
--
-- O ramo das lojas já filtrava (`s.business_type IN (barbershop,barbearia,barber)`),
-- mas o ramo de `pre_registered_businesses` não. Hoje não vaza porque os 3.343
-- registros importados são todos vertical='BARBER'; vazaria no instante em que
-- existisse um pré-cadastro de beleza, colocando salão no catálogo de barbearia.
--
-- Defensivo e sem mudança de comportamento hoje: mesma view, mais um filtro.
-- ============================================================================

CREATE OR REPLACE VIEW public.barber_catalog_profiles AS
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
            WHEN p.claimed_shop_id IS NOT NULL THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.services
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', (svc.price * 100::numeric)::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM services svc
              WHERE svc.shop_id = s.id AND svc.active = true AND svc.public_visible = true), '[]'::jsonb)
        END AS services,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.opening_hours
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
    ( SELECT item.value ->> 'storage_path'::text
           FROM jsonb_array_elements(p.media) item(value)
          WHERE (item.value ->> 'storage_path'::text) IS NOT NULL AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND COALESCE(item.value ->> 'license_status'::text, item.value ->> 'provenance_status'::text) = 'APPROVED'::text AND (item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text AND upper(COALESCE(item.value ->> 'detected_brand'::text, ''::text)) <> 'APPBARBER'::text AND lower(COALESCE(item.value ->> 'storage_path'::text, ''::text)) !~~ '%appbarber%'::text
         LIMIT 1) AS image_path,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN 'UNCLAIMED'::text
            WHEN p.ownership_verified_at IS NOT NULL AND s.claim_status = 'claimed'::text THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    p.status = 'PUBLISHED'::text AS published,
    p.claimed_shop_id IS NOT NULL AND s.bookings_enabled = true AND s.marketplace_visible = true AND s.plan_status = 'active'::text AND dz23_shop_ready_for_booking(s.id) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
    COALESCE(s.latitude, p.latitude) AS latitude,
    COALESCE(s.longitude, p.longitude) AS longitude,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', COALESCE(item.value ->> 'nome'::text, item.value ->> 'name'::text), 'specialty', COALESCE(item.value ->> 'specialty'::text, item.value ->> 'especialidade'::text))) AS jsonb_agg
               FROM jsonb_array_elements(p.professionals) item(value)
              WHERE NULLIF(btrim(COALESCE(item.value ->> 'nome'::text, item.value ->> 'name'::text)), ''::text) IS NOT NULL), '[]'::jsonb)
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                    CASE
                        WHEN lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM professionals pro
              WHERE pro.shop_id = s.id AND pro.active = true), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.payment_methods
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.amenities
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN p.social_links
            ELSE '[]'::jsonb
        END AS social_links,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN p.claimed_shop_id IS NULL THEN NULL::text
            ELSE s.website_url
        END AS website_url
   FROM pre_registered_businesses p
     LEFT JOIN shops s ON s.id = p.claimed_shop_id
  WHERE p.vertical = 'BARBER'::text AND p.catalog_visible = true AND p.catalog_classification = 'READY_FOR_CATALOG'::text AND p.provenance_status = 'APPROVED'::text AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text]))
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
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', (svc.price * 100::numeric)::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM services svc
          WHERE svc.shop_id = s.id AND svc.active = true AND svc.public_visible = true), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    s.bookings_enabled = true AND dz23_shop_ready_for_booking(s.id) AS booking_enabled,
    true AS seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                CASE
                    WHEN lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM professionals pro
          WHERE pro.shop_id = s.id AND pro.active = true), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url
   FROM shops s
  WHERE s.marketplace_visible = true AND s.plan_status = 'active'::text AND s.claim_status = 'claimed'::text AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND NOT (EXISTS ( SELECT 1
           FROM pre_registered_businesses p
          WHERE p.claimed_shop_id = s.id));
