
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS logo_url text,
  ADD COLUMN IF NOT EXISTS cover_url text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS state text,
  ADD COLUMN IF NOT EXISTS zip text,
  ADD COLUMN IF NOT EXISTS instagram_url text,
  ADD COLUMN IF NOT EXISTS facebook_url text,
  ADD COLUMN IF NOT EXISTS tiktok_url text,
  ADD COLUMN IF NOT EXISTS website_url text,
  ADD COLUMN IF NOT EXISTS business_hours jsonb DEFAULT '{
    "mon":{"open":"09:00","close":"19:00","closed":false},
    "tue":{"open":"09:00","close":"19:00","closed":false},
    "wed":{"open":"09:00","close":"19:00","closed":false},
    "thu":{"open":"09:00","close":"19:00","closed":false},
    "fri":{"open":"09:00","close":"19:00","closed":false},
    "sat":{"open":"09:00","close":"18:00","closed":false},
    "sun":{"open":"09:00","close":"13:00","closed":true}
  }'::jsonb,
  ADD COLUMN IF NOT EXISTS branding jsonb DEFAULT '{"primary_color":"#0ea5e9","accent_color":"#f59e0b","font":"Inter"}'::jsonb,
  ADD COLUMN IF NOT EXISTS public_domain text,
  ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;

DROP POLICY IF EXISTS "shop-assets read" ON storage.objects;
CREATE POLICY "shop-assets read"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);

DROP POLICY IF EXISTS "shop-assets insert" ON storage.objects;
CREATE POLICY "shop-assets insert"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);

DROP POLICY IF EXISTS "shop-assets update" ON storage.objects;
CREATE POLICY "shop-assets update"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);

DROP POLICY IF EXISTS "shop-assets delete" ON storage.objects;
CREATE POLICY "shop-assets delete"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);
