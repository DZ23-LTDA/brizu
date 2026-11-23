DROP VIEW IF EXISTS public.marketplace_shops;

CREATE VIEW public.marketplace_shops
WITH (security_invoker = off) AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude, phone,
  whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url, public_domain,
  business_hours, marketplace_premium, created_at, updated_at, amenities, payment_methods
FROM public.shops
WHERE marketplace_visible = true AND plan_status = 'active';

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;