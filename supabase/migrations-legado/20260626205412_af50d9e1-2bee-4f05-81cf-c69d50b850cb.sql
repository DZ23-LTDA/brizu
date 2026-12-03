ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS payment_methods text[] NOT NULL DEFAULT ARRAY['pix']::text[];

COMMENT ON COLUMN public.shops.payment_methods IS
  'Formas de pagamento aceitas pela loja, ex: dinheiro, cartao_credito, cartao_debito, pix.';

CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = on)
AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
       address, city, state, zip, latitude, longitude, phone,
       whatsapp_instance_name, whatsapp_status,
       instagram_url, facebook_url, tiktok_url, website_url,
       public_domain, business_hours, marketplace_premium,
       created_at, updated_at, amenities, payment_methods
  FROM public.shops
 WHERE marketplace_visible = true AND plan_status = 'active'::text;

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;