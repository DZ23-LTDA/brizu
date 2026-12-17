-- Operator-run script. Do not add to automatic migrations.
-- Set dz23.platform_cleanup_mode to 'repair' or 'activate' in this session.
-- A cutover also requires proving that the other server's executor is stopped.
-- No secret value is embedded in cron.job.command or emitted by this script.
DO $activate$
DECLARE
  mode text := current_setting('dz23.platform_cleanup_mode', true);
  base_url text;
  hook_secret text;
  existing_job bigint;
  job_command constant text := $cron_command$
DO $run$
DECLARE
  base_url text;
  hook_secret text;
BEGIN
  IF (SELECT count(*) FROM vault.secrets
      WHERE name = 'CORE_HOOK_BASE_URL') <> 1
     OR (SELECT count(*) FROM vault.secrets
      WHERE name = 'PLATFORM_CLEANUP_SECRET') <> 1 THEN
    RAISE EXCEPTION 'platform-cleanup: expected exactly one Vault entry per label';
  END IF;
  SELECT decrypted_secret INTO base_url
  FROM vault.decrypted_secrets
  WHERE name = 'CORE_HOOK_BASE_URL';
  SELECT decrypted_secret INTO hook_secret
  FROM vault.decrypted_secrets
  WHERE name = 'PLATFORM_CLEANUP_SECRET';
  IF base_url IS NULL OR base_url !~ '^https://[A-Za-z0-9.-]+(:443)?/?$'
     OR nullif(btrim(hook_secret), '') IS NULL
     OR position(chr(10) in hook_secret) > 0
     OR position(chr(13) in hook_secret) > 0 THEN
    RAISE EXCEPTION 'platform-cleanup: required Vault configuration unavailable';
  END IF;
  PERFORM net.http_post(
    url := rtrim(base_url, '/') || '/api/public/hooks/platform-cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || hook_secret
    ),
    body := '{}'::jsonb
  );
END
$run$;
$cron_command$;
BEGIN
  IF mode NOT IN ('repair', 'activate') OR mode IS NULL THEN
    RAISE EXCEPTION 'platform-cleanup: set dz23.platform_cleanup_mode';
  END IF;
  IF (SELECT count(*) FROM vault.secrets
      WHERE name = 'CORE_HOOK_BASE_URL') <> 1
     OR (SELECT count(*) FROM vault.secrets
      WHERE name = 'PLATFORM_CLEANUP_SECRET') <> 1 THEN
    RAISE EXCEPTION 'platform-cleanup: expected exactly one Vault entry per label';
  END IF;
  SELECT decrypted_secret INTO base_url
  FROM vault.decrypted_secrets
  WHERE name = 'CORE_HOOK_BASE_URL';
  SELECT decrypted_secret INTO hook_secret
  FROM vault.decrypted_secrets
  WHERE name = 'PLATFORM_CLEANUP_SECRET';
  IF base_url IS NULL OR base_url !~ '^https://[A-Za-z0-9.-]+(:443)?/?$'
     OR nullif(btrim(hook_secret), '') IS NULL
     OR position(chr(10) in hook_secret) > 0
     OR position(chr(13) in hook_secret) > 0 THEN
    RAISE EXCEPTION 'platform-cleanup: required Vault configuration unavailable';
  END IF;
  SELECT jobid INTO existing_job
  FROM cron.job WHERE jobname = 'platform-cleanup-daily';
  IF mode = 'repair' THEN
    IF existing_job IS NULL THEN
      RAISE EXCEPTION 'platform-cleanup: repair requires an existing job';
    END IF;
    PERFORM cron.alter_job(existing_job, command => job_command);
  ELSE
    IF existing_job IS NOT NULL THEN
      RAISE EXCEPTION 'platform-cleanup: activate requires no existing job';
    END IF;
    PERFORM cron.schedule('platform-cleanup-daily', '0 3 * * *', job_command);
  END IF;
END
$activate$;
