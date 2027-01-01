-- Desfaz 20261124003660: tira a vigia das rotinas e as duas rotinas dela. Volte o app antes; o app novo chamaria
-- funções que deixaram de existir. Perde-se o histórico do último fim de cada rotina; os avisos ficam no histórico, resolvidos.
BEGIN;
SET LOCAL lock_timeout = '10s';

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('brizu-vigia-das-rotinas', 'brizu-vigia-aviso');

-- sem a vigia ninguém fecharia o que está aberto
UPDATE public.platform_notifications SET resolved_at = pg_catalog.now()
 WHERE kind IN ('rotina.parada', 'rotina.com_falhas') AND resolved_at IS NULL;

DROP FUNCTION public.brizu_notas_sem_arquivo();
DROP FUNCTION public.brizu_agendar_vigia_aviso();
DROP FUNCTION public.brizu_rotinas_email_enviado(uuid[]);
DROP FUNCTION public.brizu_rotinas_devolver_email(uuid[]);
DROP FUNCTION public.brizu_rotinas_reservar_email();
DROP FUNCTION public.brizu_rotinas_situacao();
DROP FUNCTION private.brizu_vigiar_rotinas();
DROP FUNCTION public.brizu_rotina_ok(text, integer);
DROP FUNCTION private.brizu_rotinas_ler_cron();
DROP TABLE private.brizu_rotinas;

COMMIT;
