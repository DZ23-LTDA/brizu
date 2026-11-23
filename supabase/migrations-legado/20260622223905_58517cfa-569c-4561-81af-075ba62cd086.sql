
CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = true)
AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
       address, city, state, zip, latitude, longitude, phone,
       whatsapp_instance_name, whatsapp_status,
       instagram_url, facebook_url, tiktok_url, website_url, public_domain,
       business_hours, marketplace_premium,
       created_at, updated_at,
       amenities
  FROM public.shops
 WHERE marketplace_visible = true AND plan_status = 'active';

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
