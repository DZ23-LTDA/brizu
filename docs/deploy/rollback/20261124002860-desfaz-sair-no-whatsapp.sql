-- Desfaz a 20261124002860 (SAIR no WhatsApp, F27-9).
--
-- Publicar ANTES o app sem o tratamento do SAIR (senão os webhooks chamam uma
-- função que não existe e a mensagem segue sem registro). Os pedidos já gravados
-- ficam: são recusas do cliente. Por isso o CHECK de origem continua aceitando
-- 'whatsapp'.
--
-- DEPOIS de desfazer, para o próximo push não reaplicar enquanto o arquivo
-- estiver no repositório (sempre com a versão escrita):
--   supabase migration repair --status applied 20261124002860
BEGIN;
SET LOCAL lock_timeout = '15s';

DROP FUNCTION IF EXISTS public.brizu_sair_das_ofertas(uuid, text);

-- brizu_confirmar_presenca fica como está: ignorar a confirmação do SAIR não
-- muda nada sem o SAIR, e voltar atrás faria o "1" de quem já saiu se perder.

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002860';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
