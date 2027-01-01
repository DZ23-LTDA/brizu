-- Rollback da 20261124002490 (F27-5: clientes que sumiram).
-- Voltar o app junto: a aba "Sumiram" chama as funções que saem aqui.
-- Os pedidos "não chamar mais" já gravados em client_consents ficam: são
-- registro do pedido da pessoa e as campanhas continuam respeitando.
-- As marcas de pedido de exclusão saem com a tabela; reaplicar a migração as
-- reconstrói só para pedidos cuja ficha ainda esteja ligada à conta.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_clientes_que_sumiram(uuid, date, uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_nao_chamar_mais(uuid, uuid);
DROP TRIGGER IF EXISTS account_deletion_requests_marca_fichas ON public.account_deletion_requests;
DROP FUNCTION IF EXISTS private.brizu_marcar_fichas_do_pedido_de_exclusao();
DROP TRIGGER IF EXISTS clients_marca_pedido_de_exclusao ON public.clients;
DROP FUNCTION IF EXISTS private.brizu_marcar_ficha_que_perdeu_a_conta();
DROP TABLE IF EXISTS private.brizu_fichas_com_pedido_de_exclusao;

COMMIT;
