-- =====================================================================
-- CATÁLOGO — PRIVACIDADE DO PERFIL NÃO REIVINDICADO + NOTA DE QUALIDADE
--
-- 1) PII: o perfil NÃO REIVINDICADO publicava o telefone RASPADO do
--    estabelecimento. A guarda existente era tautológica —
--      CASE WHEN p.provenance_status='APPROVED' THEN coalesce(s.phone, p.phone)
--    dentro de uma consulta cujo WHERE já exigia provenance_status='APPROVED'.
--    O CASE nunca era falso. Reproduzido em transação revertida: ao tornar UM
--    pré-cadastro visível, a view devolveu "(71) 98259-2189" — telefone de um
--    negócio que nunca pediu para estar ali.
--    Correção: o telefone só sai quando existe LOJA REIVINDICADA (s.phone).
--    Pré-cadastro não reivindicado não publica telefone. Ponto.
--
-- 2) QUALIDADE: 86 registros do dataset AppBarber têm nome de outra vertical
--    ("Studio de Beleza", "Nail", "Estética") sem nenhuma marca de barbearia,
--    e todos foram carimbados vertical='BARBER' em bloco. Publicar isso faria o
--    DZ23 Barber listar salão de beleza como barbearia. A nota de qualidade
--    abaixo existe para que a revisão não aprove no escuro — ela NÃO publica
--    nada sozinha e NÃO reclassifica nada.
-- =====================================================================

CREATE OR REPLACE VIEW public.barber_catalog_profiles
WITH (security_invoker = false, security_barrier = true) AS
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
  WHERE p.catalog_visible = true AND p.catalog_classification = 'READY_FOR_CATALOG'::text AND p.provenance_status = 'APPROVED'::text AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text]))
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

REVOKE ALL ON public.barber_catalog_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.barber_catalog_profiles TO anon, authenticated, service_role;

-- Nota de qualidade de um pré-cadastro (0 a 100) + os motivos.
-- Serve à revisão humana e ao lote de importação; não decide publicação.
CREATE OR REPLACE FUNCTION public.dz23_prereg_quality(_pre_registration_id uuid)
RETURNS TABLE(score integer, issues text[])
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH p AS (SELECT * FROM public.pre_registered_businesses WHERE id = _pre_registration_id),
  chk AS (
    SELECT
      -- sinal de vertical trocada: nome de beleza sem nenhuma marca de barbearia
      (SELECT (p.vertical = 'BARBER'
               AND p.name ~* 'sal[ãa]o|beleza|est[ée]tica|nail|unha|manicure|cabelele|spa|beauty'
               AND p.name !~* 'barbear|barber') FROM p) AS vertical_suspeita,
      (SELECT (p.identity_classification = 'PROBABLE_DUPLICATE') FROM p) AS provavel_duplicado,
      (SELECT (p.identity_classification = 'NEEDS_REVIEW') FROM p) AS precisa_revisao,
      (SELECT (nullif(btrim(coalesce(p.address,'')),'') IS NULL
               AND nullif(btrim(coalesce(p.city,'')),'') IS NULL) FROM p) AS sem_localizacao,
      (SELECT (nullif(btrim(coalesce(p.phone_e164, p.phone, '')),'') IS NULL) FROM p) AS sem_telefone,
      (SELECT (p.media IS NULL OR jsonb_typeof(p.media) <> 'array'
               OR jsonb_array_length(p.media) = 0) FROM p) AS sem_midia,
      (SELECT (p.media @> '[{"storage_status":"PENDING_LEGAL_REVIEW"}]'::jsonb) FROM p) AS midia_pendente_juridico,
      (SELECT (jsonb_typeof(p.services) <> 'array' OR jsonb_array_length(coalesce(p.services,'[]'::jsonb)) = 0) FROM p) AS sem_servicos,
      (SELECT (p.removal_requested_at IS NOT NULL) FROM p) AS pediu_remocao
  )
  SELECT
    greatest(0, 100
      - CASE WHEN vertical_suspeita THEN 60 ELSE 0 END
      - CASE WHEN pediu_remocao THEN 100 ELSE 0 END
      - CASE WHEN provavel_duplicado THEN 40 ELSE 0 END
      - CASE WHEN precisa_revisao THEN 15 ELSE 0 END
      - CASE WHEN sem_localizacao THEN 25 ELSE 0 END
      - CASE WHEN sem_telefone THEN 10 ELSE 0 END
      - CASE WHEN sem_midia THEN 10 ELSE 0 END
      - CASE WHEN sem_servicos THEN 10 ELSE 0 END
    )::integer,
    array_remove(ARRAY[
      CASE WHEN vertical_suspeita THEN 'nome sugere OUTRA vertical' END,
      CASE WHEN pediu_remocao THEN 'remoção solicitada' END,
      CASE WHEN provavel_duplicado THEN 'provável duplicado' END,
      CASE WHEN precisa_revisao THEN 'identidade precisa de revisão' END,
      CASE WHEN sem_localizacao THEN 'sem endereço e sem cidade' END,
      CASE WHEN sem_telefone THEN 'sem telefone' END,
      CASE WHEN sem_midia THEN 'sem mídia' END,
      CASE WHEN sem_servicos THEN 'sem serviços' END,
      CASE WHEN midia_pendente_juridico THEN 'mídia pendente de revisão jurídica' END
    ], NULL)
  FROM chk;
$function$;
ALTER FUNCTION public.dz23_prereg_quality(uuid) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_prereg_quality(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dz23_prereg_quality(uuid) TO authenticated, service_role;
