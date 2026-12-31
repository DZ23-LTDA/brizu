-- Desfaz 20261124003660: tira a vigia das rotinas e as duas rotinas dela. Volte o app antes; o app novo chamaria
-- funções que deixaram de existir. Perde-se o histórico do último fim de cada rotina; os avisos já postos no sino ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('brizu-vigia-das-rotinas', 'brizu-vigia-aviso');

DROP FUNCTION public.brizu_agendar_vigia_aviso();
DROP FUNCTION public.brizu_rotinas_devolver_email(text[]);
DROP FUNCTION public.brizu_rotinas_reservar_email();
DROP FUNCTION public.brizu_rotinas_situacao();
DROP FUNCTION private.brizu_vigiar_rotinas();
DROP FUNCTION public.brizu_rotina_ok(text);
DROP FUNCTION private.brizu_rotinas_ler_cron();
DROP TABLE private.brizu_rotinas;

COMMIT;
