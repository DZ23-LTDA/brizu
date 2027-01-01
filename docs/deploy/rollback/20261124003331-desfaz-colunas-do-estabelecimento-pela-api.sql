-- Rollback da 20261124003331 (a API só altera as colunas de shops que uma tela grava).
-- ATENÇÃO: REABRE a falha crítica A1 do R64 no banco: a dona volta a gravar o nome da conexão de WhatsApp. O servidor
-- desta versão ainda recusa nome que não seja o do próprio estabelecimento; o app anterior, não. Só em emergência.
-- Necessário apenas para voltar ao app anterior, que grava Configurações em whatsapp_instance. O número copiado para
-- shops.whatsapp fica: whatsapp_instance nunca foi apagada.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE UPDATE ON TABLE public.shops FROM authenticated;
GRANT UPDATE ON TABLE public.shops TO authenticated;
COMMENT ON COLUMN public.shops.whatsapp IS NULL;
COMMENT ON COLUMN public.shops.whatsapp_instance IS NULL;

COMMIT;
