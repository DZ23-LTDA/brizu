-- Rollback da 20261124003327 (a cobrança de quem deixou de ser a dona termina). Volte o app ANTES.
-- ATENÇÃO: sem ela, a dona anterior volta a ser cobrada depois da troca. Antes de rodar, veja o que falta
-- encerrar (select * from public.brizu_cobrancas_a_encerrar_presas()) e a fila inteira em
-- private.brizu_cobranca_a_encerrar: a lista se perde, e o que estiver pendente precisa ser cancelado à mão na
-- Stripe. O que já foi encerrado continua encerrado.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $cron$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'brizu-encerrar-cobrancas';
  END IF;
END $cron$;

DROP TRIGGER shops_51_troca_de_dona_na_cobranca ON public.shops;
DROP FUNCTION public.brizu_agendar_encerramento_de_cobrancas();
DROP FUNCTION public.brizu_cobrancas_a_encerrar_presas();
DROP FUNCTION public.brizu_reabrir_cobranca_a_encerrar(uuid, uuid, text, text);
DROP FUNCTION public.brizu_concluir_cobranca_a_encerrar(uuid, uuid, text, boolean, text);
DROP FUNCTION public.brizu_cobranca_segue_a_encerrar(uuid, uuid);
DROP FUNCTION public.brizu_reservar_cobrancas_a_encerrar(uuid, integer);
DROP FUNCTION private.brizu_troca_de_dona_na_cobranca();
DROP FUNCTION private.brizu_registrar_cobranca_a_encerrar(uuid, text, uuid, text, text, text);
DROP TABLE private.brizu_cobranca_a_encerrar;
DROP TRIGGER a_espelho_da_stripe_em_ordem ON public.stripe_subscriptions;
DROP FUNCTION private.brizu_espelho_da_stripe_em_ordem();
ALTER TABLE public.stripe_subscriptions DROP COLUMN consultado_em;
COMMIT;

NOTIFY pgrst, 'reload schema';
