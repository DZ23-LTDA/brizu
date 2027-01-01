-- Desfaz a 20261124003755 (domínio próprio). Ordem: o app anterior antes do banco.
-- Os domínios cadastrados são apagados.
-- Para aplicar a 003755 de novo depois disto: tire a versão 20261124003755 de supabase_migrations.schema_migrations.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

DO $rotina$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'brizu-reconferir-dominios';
  END IF;
END $rotina$;
DROP FUNCTION public.brizu_agendar_dominios();
DROP FUNCTION public.brizu_dominio_reconferido(uuid, text, text);
DROP FUNCTION public.brizu_dominios_a_reconferir(integer);
DROP FUNCTION public.brizu_dominios_conhecidos();
DROP FUNCTION public.brizu_dominio_resolver(text);
DROP FUNCTION public.brizu_dominio_verificado(uuid, uuid, text);
DROP FUNCTION public.brizu_dominio_remover(uuid, uuid);
DROP FUNCTION public.brizu_dominio_cadastrar(uuid, text);
DROP FUNCTION public.brizu_dominios_da_loja(uuid);
DROP FUNCTION private.brizu_plano_tem_dominio(uuid);
DROP FUNCTION private.brizu_dona_principal(uuid, uuid);
DROP FUNCTION private.brizu_dominio_ativo(public.brizu_dominios);
DROP FUNCTION private.brizu_dominio_normal(text);
DROP TABLE public.brizu_dominios;
DROP TABLE private.brizu_planos_sem_dominio;

COMMIT;
