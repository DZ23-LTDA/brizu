-- 1. Sofia Return-Drift Alerts: Diário (03:15 UTC)
SELECT cron.schedule(
    'sofia-return-drift-alerts-job',
    '15 3 * * *',
    $$
    SELECT net.http_post(
        url := 'https://www.dz23barber.com.br/api/public/hooks/sofia-return-drift-alerts',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', (SELECT value FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1)
        ),
        body := '{}'
    )
    $$
);

-- 2. Sofia Return-Drift Backtest: Semanal (Domingos 04:45 UTC)
SELECT cron.schedule(
    'sofia-return-drift-backtest-job',
    '45 4 * * 0',
    $$
    SELECT net.http_post(
        url := 'https://www.dz23barber.com.br/api/public/hooks/sofia-return-drift-backtest',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', (SELECT value FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1)
        ),
        body := '{"window_days": 90}'
    )
    $$
);
