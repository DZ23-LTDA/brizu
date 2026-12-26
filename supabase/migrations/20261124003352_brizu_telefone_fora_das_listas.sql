-- R64 (auditoria de segurança): o telefone do estabelecimento sai das listas públicas.
--
-- Antes, barber_catalog_profiles_scoped e marketplace_shops entregavam o telefone de todos os estabelecimentos de uma
-- vez, direto na API, com a chave pública que está em qualquer página. A de marketplace_shops nem separava o
-- reivindicado do não reivindicado. Nome, endereço, cidade e o resto da vitrine seguem públicos.
--
-- A coluna phone fica nas duas visões, sempre nula: tirá-la quebraria o select=* do app que ainda está no ar.
-- brizu_telefone_da_vitrine devolve o número de UM estabelecimento, reivindicado e visível na vitrine, e só o servidor
-- a chama (service_role). O limite por IP é do servidor: aberta à chave pública, ela seria a mesma lista, um a um.
-- App desta versão antes ou junto: o app antigo com este banco só deixa de mostrar o telefone.
-- Rollback: docs/deploy/rollback/20261124003352-desfaz-telefone-fora-das-listas.sql (reabre a lista).
BEGIN;
SET LOCAL lock_timeout = '10s';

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
    NULL::text AS phone,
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
    profile.ramos,
    profile.cidade_busca,
    profile.bairro_busca
   FROM (dz23_public_projection.barber_catalog_profiles profile
     LEFT JOIN public.pre_registered_businesses preregistration ON ((preregistration.id = profile.pre_registration_id)))
  WHERE (((preregistration.id IS NULL) OR (preregistration.vertical = 'BARBER'::text)) AND ((profile.shop_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.shops public_shop
          WHERE ((public_shop.id = profile.shop_id) AND (public_shop.marketplace_visible = true) AND (public_shop.claim_status = 'claimed'::text))))));

CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops WITH (security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    NULL::jsonb AS branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    NULL::text AS phone,
    NULL::text AS whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    NULL::timestamp with time zone AS created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    public.brizu_slug_cidade(city) AS city_slug,
    booking_start_with_professional
   FROM (public.shops shop
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = shop.id)))
  WHERE ((shop.marketplace_visible = true) AND (shop.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(shop.id) END);

CREATE FUNCTION public.brizu_telefone_da_vitrine(_shop_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path TO ''
AS $$
  SELECT s.phone
    FROM public.shops s
   WHERE s.id = _shop_id
     AND s.claim_status = 'claimed'
     AND s.marketplace_visible
     AND (EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped p WHERE p.shop_id = s.id AND p.published)
       OR EXISTS (SELECT 1 FROM public.marketplace_shops m WHERE m.id = s.id))
$$;
COMMENT ON FUNCTION public.brizu_telefone_da_vitrine(uuid) IS
  'Telefone de um estabelecimento reivindicado e visível na vitrine. Só o servidor chama, com limite por IP (R64, 20261124003352).';
ALTER FUNCTION public.brizu_telefone_da_vitrine(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_telefone_da_vitrine(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_telefone_da_vitrine(uuid) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE phone IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.marketplace_shops WHERE phone IS NOT NULL) THEN
    RAISE EXCEPTION 'brizu_telefone_da_vitrine: uma lista pública ainda traz telefone';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_telefone_da_vitrine: a função tem de ser só do servidor';
  END IF;
END $$;

COMMIT;
