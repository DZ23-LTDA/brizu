-- ============================================================
-- quest226: fix de jobs pg_cron quebrados (AUDITORIA E2E 2026-08-18)
-- BUG 1: 12 jobs de migrations legadas usam "SELECT value FROM
--   vault.decrypted_secrets", mas a view expõe "decrypted_secret"
--   => ERROR column "value" does not exist (589 falhas acumuladas).
-- BUG 2: billing-reconcile-job monta headers como text; net.http_post
--   exige jsonb => ERROR function net.http_post(text, text) does not exist.
-- Correção via cron.alter_job. Idempotente.
-- Produção: tem os mesmos jobs quebrados — aplicar SOMENTE com
-- autorização explícita (§82).
-- ============================================================

do $$
declare
  j record;
  new_cmd text;
begin
  for j in
    select jobid, command
    from cron.job
    where command like '%SELECT value FROM vault.decrypted_secrets%'
  loop
    new_cmd := replace(
      j.command,
      'SELECT value FROM vault.decrypted_secrets',
      'SELECT decrypted_secret FROM vault.decrypted_secrets'
    );
    perform cron.alter_job(j.jobid, command := new_cmd);
  end loop;
end $$;

-- billing-reconcile-job: headers text -> jsonb_build_object + body jsonb
do $$
declare
  j record;
  new_cmd text;
begin
  for j in
    select jobid, command
    from cron.job
    where jobname = 'billing-reconcile-job'
      and command like '%headers := ''{"Content-Type"%'
  loop
    new_cmd := E'\n  SELECT net.http_post(\n    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = ''CORE_HOOK_BASE_URL'' LIMIT 1) || ''/api/public/hooks/billing-reconcile'',\n    headers := jsonb_build_object(''Content-Type'',''application/json'',''x-cron-secret'',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = ''CRON_SECRET'' LIMIT 1)),\n    body := ''{}''::jsonb\n  );\n  ';
    perform cron.alter_job(j.jobid, command := new_cmd);
  end loop;
end $$;
