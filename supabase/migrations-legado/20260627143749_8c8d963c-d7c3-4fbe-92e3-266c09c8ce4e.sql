
SELECT cron.unschedule('dz23-barber-reminders-15min');
SELECT cron.unschedule('mp-pix-renewals-daily');
SELECT cron.unschedule('mp-reconcile-daily');
SELECT cron.unschedule('mp-reconcile-subscriptions-daily');
SELECT cron.unschedule('sofia-auto-insights-daily');
SELECT cron.unschedule('sofia-content-daily');
SELECT cron.unschedule('sofia-review-requests');

SELECT cron.schedule('dz23-barber-reminders-15min','*/15 * * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/barber-reminders',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('mp-pix-renewals-daily','0 13 * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/mp-pix-renewals',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('mp-reconcile-daily','0 3 * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/mp-reconcile',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('mp-reconcile-subscriptions-daily','0 4 * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/mp-reconcile-subscriptions',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('sofia-auto-insights-daily','0 8 * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/sofia-auto-insights',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('sofia-content-daily','0 9 * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/sofia-content',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);

SELECT cron.schedule('sofia-review-requests','*/15 * * * *', $cron$
  SELECT net.http_post(
    url:='https://project--d6ec7b5f-bedf-447e-a8cc-f355844d5ad6.lovable.app/api/public/hooks/review-requests',
    headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret','REDACTED_ROTATED_SEE_DOCS_CRON_SECRET_MD'),
    body:='{}'::jsonb);
$cron$);
