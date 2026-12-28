-- Desfaz 20261124003466 ("Denunciar este perfil"). Voltar primeiro o app.
-- ATENÇÃO: apaga as denúncias, os contatos, o registro dos atos e a marca de escondido (o perfil volta à vitrine).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),
      ('private.denuncias_de_perfil_contatos', 'apagar_apos < pg_catalog.now()'),
      ('private.denuncias_de_perfil', 'encerrada_em < pg_catalog.now() - interval ''12 months'''),$de$,
  $para$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),$para$);

SELECT pg_temp.trocar(
  'public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)',
  $de$IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id)
     OR EXISTS (SELECT 1 FROM private.perfis_escondidos e WHERE e.shop_id = _shop_id AND e.bloqueia_agendamento) THEN$de$,
  $para$IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN$para$);

-- as visões como a 003352 as deixou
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

DROP FUNCTION IF EXISTS public.brizu_denunciar_perfil(text, text, text, text, text);
DROP FUNCTION IF EXISTS public.brizu_perfil_indisponivel(text);
DROP FUNCTION IF EXISTS public.brizu_denuncias_listar(boolean, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.brizu_denuncias_do_perfil(uuid, boolean, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.brizu_perfis_escondidos(timestamptz, uuid);
DROP FUNCTION IF EXISTS private.brizu_denuncias_pagina(uuid, boolean, timestamptz, uuid);
DROP FUNCTION IF EXISTS private.brizu_horarios_com_sinal(uuid);
DROP FUNCTION IF EXISTS public.brizu_denuncia_agir(uuid, text, text);
DROP FUNCTION IF EXISTS public.brizu_perfil_esconder(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.brizu_perfil_mostrar(uuid, text);
DROP FUNCTION IF EXISTS public.lgpd_denuncias_do_contato(text, boolean);
DROP FUNCTION IF EXISTS public.brizu_aviso_do_perfil(uuid);
DROP FUNCTION IF EXISTS private.brizu_exige_super_admin();
DROP TABLE IF EXISTS private.perfis_escondidos;
DROP TABLE IF EXISTS private.denuncias_de_perfil_atos;
DROP TABLE IF EXISTS private.denuncias_de_perfil_contatos;
DROP TABLE IF EXISTS private.denuncias_de_perfil;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
