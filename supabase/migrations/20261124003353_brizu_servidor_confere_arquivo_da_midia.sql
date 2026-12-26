-- O servidor confere o nome e o tipo do arquivo antes de enviar a mídia do Atendimento (R64).
--
-- O consumidor da fila já compara o texto e a legenda do evento com a mensagem gravada; o nome e o tipo do arquivo
-- vinham só do evento. O gravado está em whatsapp_media_pedidos, que o servidor não lia (20261124002410).
-- Só leitura, e só das colunas da comparação: quem abriu o pedido e a impressão do arquivo continuam fora. Uma função
-- para devolver duas colunas seria mais uma rotina exposta, com a mesma leitura por baixo.
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT SELECT (id, shop_id, conversation_id, file_name, mime_type)
  ON TABLE public.whatsapp_media_pedidos TO service_role;

COMMIT;
