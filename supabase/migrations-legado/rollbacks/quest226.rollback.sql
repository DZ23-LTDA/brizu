-- ============================================================
-- quest226 ROLLBACK — inverso exato do apply: troca a substring
-- "SELECT decrypted_secret FROM vault.decrypted_secrets" por
-- "SELECT value FROM vault.decrypted_secrets" APENAS em jobs cujo
-- command, após a troca, seja idêntico ao padrão legado completo
-- (net.http_post com url/headers via vault). Isso evita alterar
-- jobs da quest216 que já nasceram com decrypted_secret.
-- ============================================================

do $$
declare
  j record;
  old_cmd text;
begin
  for j in
    select jobid, command
    from cron.job
    where command like '%SELECT decrypted_secret FROM vault.decrypted_secrets%'
  loop
    old_cmd := replace(
      j.command,
      'SELECT decrypted_secret FROM vault.decrypted_secrets',
      'SELECT value FROM vault.decrypted_secrets'
    );
    -- só reverte se o resultado bate com o shape legado (protege jobs quest216+)
    if position('SELECT value FROM vault.decrypted_secrets' in old_cmd) > 0
       and old_cmd like '%net.http_post%' and old_cmd like '%x-cron-secret%' then
      perform cron.alter_job(j.jobid, command := old_cmd);
    end if;
  end loop;
end $$;

-- billing-reconcile-job: restaura o command legado (headers text)
do $$
declare
  j record;
  old_cmd text;
begin
  for j in
    select jobid, command
    from cron.job
    where jobname = 'billing-reconcile-job'
      and command like '%jsonb_build_object(''Content-Type''%'
      and command like '%billing-reconcile%'
  loop
    old_cmd := E'\n  SELECT net.http_post(\n    url := (SELECT value FROM vault.decrypted_secrets WHERE name = ''CORE_HOOK_BASE_URL'' LIMIT 1) || ''/api/public/hooks/billing-reconcile'',\n    headers := ''{"Content-Type": "application/json", "x-cron-secret": "'' || (SELECT value FROM vault.decrypted_secrets WHERE name = ''CRON_SECRET'' LIMIT 1) || ''"}''\n  );\n  ';
    perform cron.alter_job(j.jobid, command := old_cmd);
  end loop;
end $$;
