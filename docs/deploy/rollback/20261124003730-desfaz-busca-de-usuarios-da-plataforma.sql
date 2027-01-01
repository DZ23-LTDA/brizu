-- Rollback da 20261124003730 (busca de usuários da plataforma).
-- ORDEM OBRIGATÓRIA: publique antes a versão do app anterior a ela (e a ACL do corte sem a rotina);
-- o app desta versão chama a função e a tela de usuários falharia sem ela.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_usuarios_da_plataforma(text, text, integer, integer);

COMMIT;
