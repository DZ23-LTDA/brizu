
-- P0 Marketplace Hardening (FASE 113A)

-- 1) View pública só com campos seguros + filtros de visibilidade
CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = true)
AS
SELECT
  id, slug, name, business_type,
  logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude,
  phone, whatsapp_instance_name, whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url, public_domain,
  business_hours,
  created_at, updated_at
FROM public.shops
WHERE marketplace_visible = true
  AND plan_status = 'active';

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;

-- 2) Remover leitura pública irrestrita à tabela shops
DROP POLICY IF EXISTS "Shops: anon public read" ON public.shops;
DROP POLICY IF EXISTS "Shops: authenticated public read" ON public.shops;

-- 3) Garantir leitura para dono (members policy já existe via is_shop_member)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='shops' AND policyname='Shops: owner read'
  ) THEN
    CREATE POLICY "Shops: owner read" ON public.shops
      FOR SELECT TO authenticated
      USING (auth.uid() = owner_id);
  END IF;
END $$;
