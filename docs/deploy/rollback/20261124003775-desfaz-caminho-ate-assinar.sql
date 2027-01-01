-- Desfaz 20261124003775. Antes, voltar o app. Perdem-se as contagens do site: guarde antes, com o comando do roteiro (item V4).
-- O que a rotina já apagou das contagens do agendamento (mais de 13 meses) não volta.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- com contagem a perder, só segue quem disser que já guardou: SET brizu.historico_guardado = 'sim'; na mesma sessão
DO $$
BEGIN
  IF coalesce(current_setting('brizu.historico_guardado', true), '') <> 'sim'
     AND EXISTS (SELECT 1 FROM private.brizu_passos_do_site) THEN
    RAISE EXCEPTION '3775: há contagens do site. Guarde-as (roteiro, item V4) e rode antes: SET brizu.historico_guardado = ''sim'';';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'brizu-retencao-contagens';
  END IF;
  IF to_regclass('private.brizu_rotinas') IS NOT NULL THEN
    DELETE FROM private.brizu_rotinas WHERE nome = 'brizu-retencao-contagens';
  END IF;
END $$;

DROP FUNCTION private.brizu_apagar_contagens_antigas();
DROP FUNCTION public.brizu_plataforma_caminho_ate_assinar(uuid, integer);
DROP FUNCTION public.brizu_contar_passo_do_site(text, text);
DROP TABLE private.brizu_passos_do_site;
NOTIFY pgrst, 'reload schema';
COMMIT;
