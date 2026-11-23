-- FASE 123C-B: Marketplace public surface
-- Recreate marketplace_shops without security_invoker so it runs with
-- the view owner's privileges (postgres), bypassing shops RLS.
-- Add marketplace_premium so cities.functions.ts no longer needs to read shops.

DROP VIEW IF EXISTS public.marketplace_shops;

CREATE VIEW public.marketplace_shops
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  id, slug, name, business_type, logo_url, cover_url, primary_color,
  branding, address, city, state, zip, latitude, longitude, phone,
  whatsapp_instance_name, whatsapp_status, instagram_url, facebook_url,
  tiktok_url, website_url, public_domain, business_hours,
  marketplace_premium,
  created_at, updated_at
FROM public.shops
WHERE marketplace_visible = true
  AND plan_status = 'active';

-- Public surface: grant SELECT on the view only. Base table shops stays private.
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
GRANT ALL    ON public.marketplace_shops TO service_role;