-- Migration para correções críticas de Fase 1

-- 1. Segurança de Storage (Drop de policies permissivas e recriação restrita)
DO $$ 
BEGIN
    DROP POLICY IF EXISTS "Public Read shop-assets" ON storage.objects;
    DROP POLICY IF EXISTS "Public Read blog-covers" ON storage.objects;
    DROP POLICY IF EXISTS "Public Read shop-assets restricted" ON storage.objects;
EXCEPTION WHEN OTHERS THEN 
    NULL;
END $$;

CREATE POLICY "Public Read shop-assets restricted" ON storage.objects
  FOR SELECT TO anon
  USING (
    bucket_id = 'shop-assets' AND
    (storage.foldername(name))[1] IN ('logo', 'cover')
  );

-- 2. Limpeza de policies de Business Hours
DROP POLICY IF EXISTS "business_hours public read" ON public.business_hours;

-- 3. Revogação de privilégios órfãos para anon
REVOKE SELECT, INSERT ON public.appointments FROM anon;
REVOKE SELECT ON public.referrals FROM anon;

-- 4. Reagendamento de Crons para Produção
-- Remove jobs antigos individualmente para evitar erro se algum não existir
DO $$
BEGIN
    PERFORM cron.unschedule('barber-reminders-job');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
    PERFORM cron.unschedule('review-requests-job');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
    PERFORM cron.unschedule('sofia-auto-insights-job');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
    PERFORM cron.unschedule('sofia-content-job');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Agenda novos jobs
SELECT cron.schedule(
  'barber-reminders-job',
  '*/15 * * * *',
  $$ 
  SELECT net.http_post(
    url := 'https://www.dz23barber.com.br/api/public/hooks/barber-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', current_setting('vault.cron_secret', true))
  );
  $$
);

SELECT cron.schedule(
  'review-requests-job',
  '0 * * * *',
  $$ 
  SELECT net.http_post(
    url := 'https://www.dz23barber.com.br/api/public/hooks/review-requests',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', current_setting('vault.cron_secret', true))
  );
  $$
);

SELECT cron.schedule(
  'sofia-auto-insights-job',
  '0 3 * * *',
  $$ 
  SELECT net.http_post(
    url := 'https://www.dz23barber.com.br/api/public/hooks/sofia-auto-insights',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', current_setting('vault.cron_secret', true))
  );
  $$
);

SELECT cron.schedule(
  'sofia-content-job',
  '0 4 * * *',
  $$ 
  SELECT net.http_post(
    url := 'https://www.dz23barber.com.br/api/public/hooks/sofia-content',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', current_setting('vault.cron_secret', true))
  );
  $$
);
