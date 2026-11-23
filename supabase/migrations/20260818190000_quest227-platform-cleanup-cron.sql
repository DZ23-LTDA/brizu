-- =============================================================
-- quest227 — agendar platform-cleanup diario + prune de cron.job_run_details
-- (auditoria E2E G.2). Autorizado pelo usuario em 2026-08-18.
-- Idempotente: so cria os jobs se nao existirem.
-- =============================================================

do $$
declare
  hook_url text;
  cron_sec text;
begin
  if exists (select 1 from cron.job where jobname = 'platform-cleanup-daily') then
    return;
  end if;

  select decrypted_secret into hook_url from vault.decrypted_secrets where name = 'CORE_HOOK_BASE_URL' limit 1;
  select decrypted_secret into cron_sec from vault.decrypted_secrets where name = 'CRON_SECRET' limit 1;

  if hook_url is null or cron_sec is null then
    raise exception 'quest227: vault sem CORE_HOOK_BASE_URL ou CRON_SECRET';
  end if;

  perform cron.schedule(
    'platform-cleanup-daily',
    '0 3 * * *',
    format(
      'SELECT net.http_post(url := %L || ''/api/public/hooks/platform-cleanup'', headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-secret'',%L), body := ''{}''::jsonb);',
      hook_url, cron_sec
    )
  );
end $$;

-- Prune de cron.job_run_details (historico de execucoes cresce sem limite)
do $$
begin
  if exists (select 1 from cron.job where jobname = 'cron-run-details-prune') then
    return;
  end if;
  perform cron.schedule(
    'cron-run-details-prune',
    '30 3 * * *',
    'DELETE FROM cron.job_run_details WHERE end_time < now() - interval ''7 days'''
  );
end $$;

-- Verificacao:
-- SELECT jobname, schedule FROM cron.job WHERE jobname IN ('platform-cleanup-daily','cron-run-details-prune');
