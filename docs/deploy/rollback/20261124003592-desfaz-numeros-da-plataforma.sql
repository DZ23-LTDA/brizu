-- Rollback da 20261124003592 (números da plataforma somados no banco).
-- Ordem: primeiro volte o app para uma versão que lê as linhas soltas; senão a lista de empresas e as duas telas de
-- números mostram o aviso de erro enquanto as rotinas não existem. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_plataforma_numeros_das_lojas(uuid[]);
DROP FUNCTION IF EXISTS public.brizu_plataforma_resumo();

COMMIT;
