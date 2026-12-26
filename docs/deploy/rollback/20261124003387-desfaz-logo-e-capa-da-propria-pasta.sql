-- Rollback da 20261124003387 (logo e capa só do próprio estabelecimento). ATENÇÃO: o banco volta a aceitar como logo ou
-- capa o arquivo de outro estabelecimento; o app novo continua sem assinar o link dele. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS brizu_logo_e_capa_da_propria_loja ON public.shops;
DROP FUNCTION IF EXISTS private.brizu_logo_e_capa_da_propria_loja();
DROP FUNCTION IF EXISTS private.brizu_arquivo_da_loja(uuid, text, text);

COMMIT;
