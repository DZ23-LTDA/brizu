-- Rollback da 20261124002410 (fila de saída atômica para MÍDIA no atendimento do WhatsApp).
-- Escrito depois, no levantamento M10 de 24/12: a migração só CRIA objetos (tabela, cinco funções e
-- a rotina de hora em hora), então a volta é desagendar a rotina e apagar o que ela criou.
-- Volte o app ANTES: sendWhatsAppMedia e o ChatWindow (src/lib/atendimento/whatsapp-media.functions.ts,
-- src/components/admin/atendimento/ChatWindow.tsx) chamam abrir_pedido_de_midia_whatsapp,
-- enqueue_whatsapp_media e cancelar_pedido_de_midia_whatsapp; sem elas todo envio de mídia falha.
-- PERDE só o registro dos pedidos (public.whatsapp_media_pedidos): pedido aberto some e o anexo
-- subido para o bucket whatsapp-media sai pela retenção do bucket. As mensagens já enfileiradas
-- (o id da mensagem é o id do pedido) e o outbox NÃO são tocados e seguem para o provedor.
-- Depois, REGERE a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit: o
-- reconciliar-acl-funcoes.sql desta versão ainda cita as cinco funções e falha sem elas.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $desagenda$
BEGIN
  -- aninhado de propósito: o plpgsql só analisa `cron.job` quando chega nele, então sem pg_cron
  -- (banco de teste) o bloco passa em vez de falhar com "schema cron does not exist"
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-expirar-pedidos-de-midia') THEN
      PERFORM cron.unschedule('brizu-expirar-pedidos-de-midia');
    END IF;
  END IF;
END $desagenda$;

DROP FUNCTION IF EXISTS public.brizu_agendar_expiracao_pedidos_de_midia();
DROP FUNCTION IF EXISTS public.brizu_expirar_pedidos_de_midia_whatsapp();
DROP FUNCTION IF EXISTS public.cancelar_pedido_de_midia_whatsapp(uuid, uuid);
DROP FUNCTION IF EXISTS public.enqueue_whatsapp_media(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.abrir_pedido_de_midia_whatsapp(uuid, text, text, text, text, boolean);
DROP TABLE IF EXISTS public.whatsapp_media_pedidos;

COMMIT;
