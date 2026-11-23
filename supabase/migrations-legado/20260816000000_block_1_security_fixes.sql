-- 1. Revoke public SELECT on referrals (Audit Item 7)
REVOKE SELECT ON public.referrals FROM anon;

-- 2. Ensure shops has index on shop_id (performance/security)
CREATE INDEX IF NOT EXISTS idx_shops_id ON public.shops(id);

-- 3. Correct cron job URLs to production domain (Audit Item 3)
-- This assumes pg_cron is available and configured
DO $$
BEGIN
  UPDATE cron.job 
  SET url = REPLACE(url, 'id-preview--8d891c38-cf08-4552-8d28-088813893603.lovable.app', 'www.dz23barber.com.br')
  WHERE url LIKE '%lovable.app%';
  
  -- Ensure headers use the secure secret from app settings if available, else a placeholder to be changed manually
  UPDATE cron.job
  SET headers = jsonb_set(
    COALESCE(headers, '{}'::jsonb), 
    '{x-cron-secret}', 
    to_jsonb(COALESCE(current_setting('app.settings.cron_secret', true), 'MANUAL_REQUIRED'))
  )
  WHERE headers->>'x-cron-secret' IS NULL OR headers->>'x-cron-secret' = 'MANUAL_REQUIRED';
END $$;
