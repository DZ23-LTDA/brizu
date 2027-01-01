-- Rollback da 20261124002560 (índice das mudanças da fila do Atendimento).
-- O app continua funcionando sem o índice, só mais lento. O DROP trava leitura
-- e escrita por instantes; se houver consulta longa, o lock_timeout faz falhar
-- sem mudar nada (rodar de novo).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP INDEX IF EXISTS public.idx_wa_conv_shop_updated;

COMMIT;
