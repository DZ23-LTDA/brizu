-- Rollback da 20261124003602 (o banco confere o CNPJ do estabelecimento). Nenhum dado muda. Depois dele, a API volta a
-- aceitar CNPJ inválido; as telas e o servidor continuam conferindo.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER brizu_shops_cnpj_valido ON public.shops;
DROP FUNCTION private.brizu_shops_confere_cnpj();
DROP FUNCTION private.brizu_cnpj_valido(text);
COMMIT;
