-- Rollback da 20261124003390 (a saída da equipe corta o Google). Volte o app ANTES.
-- ATENÇÃO: sem a regra, quem sair da equipe volta a receber os clientes no Google. As conexões já retiradas NÃO voltam (cada
-- pessoa conecta de novo). Se a fila ainda tem conexões, este arquivo PARA: apagar a fila perderia a chave que permite
-- limpar os eventos e devolver o acesso. Ligue a rotina e espere esvaziar, ou apague a fila à mão, sabendo disso.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar) THEN
    RAISE EXCEPTION 'há conexões do Google à espera de limpeza em private.brizu_google_a_encerrar; veja o começo deste arquivo';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-encerrar-google') THEN
    PERFORM cron.unschedule('brizu-encerrar-google');
  END IF;
END
$$;

DROP TRIGGER IF EXISTS zz_saida_corta_google ON public.professionals;
DROP TRIGGER IF EXISTS zz_exclusao_corta_google ON public.professionals;
DROP FUNCTION IF EXISTS private.brizu_saida_corta_google();
DROP FUNCTION IF EXISTS public.brizu_desligar_google_sem_acesso(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_google_sem_acesso(uuid);
DROP FUNCTION IF EXISTS public.brizu_sair_da_equipe(uuid);
DROP FUNCTION IF EXISTS private.brizu_cortar_google(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.brizu_reservar_encerramento_google(integer);
DROP FUNCTION IF EXISTS public.brizu_eventos_do_encerramento_google(uuid, uuid, text[]);
DROP FUNCTION IF EXISTS public.brizu_destino_da_chave_google(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_concluir_encerramento_google(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.brizu_situacao_encerramento_google();
DROP FUNCTION IF EXISTS public.brizu_agendar_encerramento_google();
DROP FUNCTION IF EXISTS private.brizu_apaga_contatos_do_google();
DROP TABLE IF EXISTS private.brizu_google_eventos_a_limpar;
DROP TABLE IF EXISTS private.brizu_google_contatos_a_apagar;
DROP TABLE IF EXISTS private.brizu_google_a_encerrar;
DROP TABLE IF EXISTS private.brizu_apagar_em_terceiros;

COMMIT;
