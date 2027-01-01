-- Desfaz 20261124003625 (promoção por serviço e dia). Primeiro o app volta, depois este arquivo.
-- Rode-o DEPOIS do desfazer da 003626 (o agendamento/fechamento que chama private.brizu_promocao_aplicavel):
-- em ordem inversa das migrações isso já acontece.
-- A tabela public.shop_promotions é configuração (promoções cadastradas), não dado de dinheiro: o desfazer a
-- remove. As promoções cadastradas se perdem; recadastre ao aplicar de novo. Nada de receita, comissão ou
-- resgate depende dela diretamente (o desconto já foi gravado no preço/discount_cents de quem resgatou).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS private.brizu_promocao_aplicavel(uuid, uuid, timestamp with time zone, integer);
DROP TABLE IF EXISTS public.shop_promotions;

COMMIT;
