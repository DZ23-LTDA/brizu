ALTER VIEW public.marketplace_shops SET (security_invoker = true);

DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;
CREATE POLICY "Shops: public marketplace read"
ON public.shops
FOR SELECT
TO anon, authenticated
USING (marketplace_visible = true AND plan_status = 'active');

GRANT SELECT (
  id,
  slug,
  name,
  business_type,
  logo_url,
  cover_url,
  primary_color,
  branding,
  address,
  city,
  state,
  zip,
  latitude,
  longitude,
  phone,
  whatsapp_instance_name,
  whatsapp_status,
  instagram_url,
  facebook_url,
  tiktok_url,
  website_url,
  public_domain,
  business_hours,
  marketplace_premium,
  created_at,
  updated_at,
  amenities,
  marketplace_visible,
  plan_status
) ON public.shops TO anon;

GRANT SELECT (
  id,
  slug,
  name,
  business_type,
  logo_url,
  cover_url,
  primary_color,
  branding,
  address,
  city,
  state,
  zip,
  latitude,
  longitude,
  phone,
  whatsapp_instance_name,
  whatsapp_status,
  instagram_url,
  facebook_url,
  tiktok_url,
  website_url,
  public_domain,
  business_hours,
  marketplace_premium,
  created_at,
  updated_at,
  amenities,
  marketplace_visible,
  plan_status
) ON public.shops TO authenticated;

GRANT SELECT ON public.marketplace_shops TO anon;
GRANT SELECT ON public.marketplace_shops TO authenticated;
GRANT SELECT ON public.marketplace_shops TO service_role;