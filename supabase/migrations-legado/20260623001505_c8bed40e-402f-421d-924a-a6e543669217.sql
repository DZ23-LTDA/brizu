
-- =================================================================
-- Convert public views to security_invoker=on (linter-compliant)
-- and grant anon column-level access to the safe columns only.
-- =================================================================

ALTER VIEW public.marketplace_shops    SET (security_invoker = on);
ALTER VIEW public.public_professionals SET (security_invoker = on);
ALTER VIEW public.public_services      SET (security_invoker = on);

-- ---------- SHOPS ----------
-- Anon precisa ler apenas linhas marketplace-ativas e apenas colunas seguras.
CREATE POLICY "Shops: public marketplace read"
  ON public.shops
  FOR SELECT
  TO anon
  USING (marketplace_visible = true AND plan_status = 'active');

GRANT SELECT (
  id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude, phone,
  whatsapp_instance_name, whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url,
  public_domain, business_hours, marketplace_premium, marketplace_visible,
  plan_status, created_at, updated_at, amenities
) ON public.shops TO anon;

-- ---------- PROFESSIONALS ----------
CREATE POLICY "Pro: anon read"
  ON public.professionals
  FOR SELECT
  TO anon
  USING (active = true);

GRANT SELECT (
  id, shop_id, name, specialty, photo_url, active, created_at, updated_at
) ON public.professionals TO anon;

-- ---------- SERVICES ----------
CREATE POLICY "Srv: public read"
  ON public.services
  FOR SELECT
  TO anon
  USING (active = true);

GRANT SELECT (
  id, shop_id, name, category, price, duration_minutes, active, created_at, updated_at
) ON public.services TO anon;
