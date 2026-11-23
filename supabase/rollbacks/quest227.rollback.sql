-- Rollback quest227: remove os jobs criados
select cron.unschedule(jobid) from cron.job where jobname = 'platform-cleanup-daily';
select cron.unschedule(jobid) from cron.job where jobname = 'cron-run-details-prune';
