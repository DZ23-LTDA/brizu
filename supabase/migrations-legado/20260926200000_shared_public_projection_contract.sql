BEGIN;

-- Public marketplace views intentionally run as their owner. The base tables
-- contain tenant-private columns and authenticated users need broader access to
-- their own tenant, so security_invoker would either break the public journey
-- or expose private columns through the base table. These views are the narrow,
-- read-only projection boundary and must keep security_barrier enabled.

CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  shop.id,
  shop.slug,
  shop.name,
  shop.business_type,
  shop.logo_url,
  shop.cover_url,
  shop.primary_color,
  shop.branding,
  shop.address,
  shop.city,
  shop.state,
  shop.zip,
  shop.latitude,
  shop.longitude,
  shop.phone,
  NULL::text AS whatsapp_status,
  shop.instagram_url,
  shop.facebook_url,
  shop.tiktok_url,
  shop.website_url,
  shop.public_domain,
  shop.business_hours,
  shop.marketplace_premium,
  shop.created_at,
  shop.updated_at,
  shop.amenities,
  shop.payment_methods,
  shop.description
FROM public.shops shop
WHERE shop.marketplace_visible = true
  AND shop.plan_status = 'active';

CREATE OR REPLACE VIEW public.marketplace_shop_stats
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  shop.id AS shop_id,
  shop.slug,
  coalesce(avg(review.rating)::numeric(3, 2), 0::numeric) AS avg_rating,
  count(review.id)::integer AS reviews_count
FROM public.shops shop
LEFT JOIN public.shop_reviews review ON review.shop_id = shop.id
WHERE shop.marketplace_visible = true
  AND shop.plan_status = 'active'
GROUP BY shop.id, shop.slug;

CREATE OR REPLACE VIEW public.public_services
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  service.id,
  service.shop_id,
  service.name,
  service.category,
  service.price,
  service.duration_minutes,
  service.active,
  NULL::timestamptz AS created_at,
  NULL::timestamptz AS updated_at
FROM public.services service
JOIN public.shops shop ON shop.id = service.shop_id
WHERE service.active = true
  AND service.public_visible = true
  AND shop.marketplace_visible = true
  AND shop.plan_status = 'active';

CREATE OR REPLACE VIEW public.public_professionals
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  professional.id,
  professional.shop_id,
  professional.name,
  professional.specialty,
  professional.photo_url,
  professional.active,
  NULL::timestamptz AS created_at,
  NULL::timestamptz AS updated_at
FROM public.professionals professional
JOIN public.shops shop ON shop.id = professional.shop_id
WHERE professional.active = true
  AND shop.marketplace_visible = true
  AND shop.plan_status = 'active'
  AND EXISTS (
    SELECT 1
    FROM public.professional_services assignment
    JOIN public.services service
      ON service.id = assignment.service_id
     AND service.shop_id = assignment.shop_id
    WHERE assignment.shop_id = professional.shop_id
      AND assignment.professional_id = professional.id
      AND service.active = true
      AND service.public_visible = true
  );

REVOKE ALL PRIVILEGES ON TABLE public.marketplace_shops
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.marketplace_shop_stats
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.public_services
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.public_professionals
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.marketplace_shops
  TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_shop_stats
  TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.public_services
  TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.public_professionals
  TO anon, authenticated, service_role;

COMMENT ON VIEW public.marketplace_shops IS
  'Read-only public projection. SECURITY DEFINER is intentional; security_barrier and a minimal SELECT-only ACL protect private shops columns.';
COMMENT ON VIEW public.marketplace_shop_stats IS
  'Read-only aggregate for shops explicitly published in the marketplace.';
COMMENT ON VIEW public.public_services IS
  'Read-only public services projection; tenant-private service columns are excluded.';
COMMENT ON VIEW public.public_professionals IS
  'Read-only public professionals assigned to at least one active public service.';

DO $assertions$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'marketplace_shops',
    'marketplace_shop_stats',
    'public_services',
    'public_professionals'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class relation
      JOIN pg_catalog.pg_namespace namespace
        ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = view_name
        AND relation.relkind = 'v'
        AND coalesce(relation.reloptions, ARRAY[]::text[])
          @> ARRAY['security_invoker=false', 'security_barrier=true']
    ) THEN
      RAISE EXCEPTION 'public projection options mismatch: %', view_name;
    END IF;

    IF NOT has_table_privilege('anon', format('public.%I', view_name), 'SELECT')
       OR NOT has_table_privilege('authenticated', format('public.%I', view_name), 'SELECT')
       OR NOT has_table_privilege('service_role', format('public.%I', view_name), 'SELECT')
       OR has_table_privilege('anon', format('public.%I', view_name), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', format('public.%I', view_name), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN
      RAISE EXCEPTION 'public projection ACL mismatch: %', view_name;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.shops', 'SELECT')
     OR has_table_privilege('anon', 'public.services', 'SELECT')
     OR has_table_privilege('anon', 'public.professionals', 'SELECT')
  THEN
    RAISE EXCEPTION 'anonymous base-table access detected';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.marketplace_shops
    WHERE whatsapp_status IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'technical WhatsApp state leaked by marketplace_shops';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.public_professionals professional
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.professional_services assignment
      JOIN public.services service
        ON service.id = assignment.service_id
       AND service.shop_id = assignment.shop_id
      WHERE assignment.shop_id = professional.shop_id
        AND assignment.professional_id = professional.id
        AND service.active = true
        AND service.public_visible = true
    )
  ) THEN
    RAISE EXCEPTION 'unassigned professional leaked by public projection';
  END IF;
END;
$assertions$;

COMMIT;
