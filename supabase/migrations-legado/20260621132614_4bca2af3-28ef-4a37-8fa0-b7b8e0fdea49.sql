CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'barber-reminders-hourly') THEN
    PERFORM cron.unschedule('barber-reminders-hourly');
  END IF;
END $$;

SELECT cron.schedule(
  'barber-reminders-hourly',
  '0 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/barber-reminders',
    headers := '{"Content-Type":"application/json","apikey":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZtZnFieXhuaWVnbWJscm1zdmVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5ODg3NDMsImV4cCI6MjA5NzU2NDc0M30.i3tqNW2etRXfNQm3S4OaH28_q1TXfnLTcWLoeNbgzSA"}'::jsonb,
    body := '{}'::jsonb
  );
  $cron$
);
