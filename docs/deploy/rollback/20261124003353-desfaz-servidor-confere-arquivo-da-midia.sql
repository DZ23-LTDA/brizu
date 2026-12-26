-- Rollback da 20261124003353 (o servidor lê o nome e o tipo do arquivo do pedido de mídia).
-- Primeiro o app, depois este SQL: com o app novo no ar e sem esta leitura, imagem, vídeo e documento do Atendimento
-- NÃO saem (a conferência falha, a fila tenta de novo e a mensagem termina como falha). Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE SELECT (id, shop_id, conversation_id, file_name, mime_type)
  ON TABLE public.whatsapp_media_pedidos FROM service_role;

COMMIT;
