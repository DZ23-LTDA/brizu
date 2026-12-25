-- Rollback da 20261124003158 (na troca de dona, a anterior sai da equipe e a nova entra). Volte o app
-- ANTES: o servidor novo só grava shops.owner_id e conta com o gatilho para pôr a nova na equipe.
-- ATENÇÃO: sem o gatilho, a dona anterior volta a ficar na equipe com papel owner, vendo o dinheiro da
-- loja, a cada troca: tire à mão. Nenhum dado volta: quem já saiu continua fora (a dona atual pode
-- incluir de novo).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS shops_50_troca_de_dona_na_equipe ON public.shops;
DROP FUNCTION IF EXISTS private.brizu_troca_de_dona_na_equipe();

COMMIT;
