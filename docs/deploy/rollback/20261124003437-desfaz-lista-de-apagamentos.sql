-- Desfaz a 003437. Os arquivos já gravados no servidor ficam: apague-os à mão se for o caso.
-- Tire também a linha de public.brizu_lista_de_apagamentos() em scripts/cutover/reconciliar-acl-funcoes.sql,
-- senão o passo que reconcilia as permissões falha numa função que não existe mais.
BEGIN;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'brizu-lista-de-apagamentos';
DROP FUNCTION IF EXISTS public.brizu_lista_de_apagamentos();
DROP INDEX IF EXISTS public.whatsapp_messages_apagada_em_idx;
COMMIT;
