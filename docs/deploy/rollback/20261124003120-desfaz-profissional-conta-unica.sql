-- Desfaz a 20261124003120 (convidar e revogar o acesso do profissional numa transação).
-- Apaga as funções revogar_acesso_do_profissional e
-- ligar_conta_ao_profissional.
-- Antes de rodar: o servidor (src/lib/loja/acesso-do-profissional.functions.ts) chama essas funções para convidar e
-- revogar; sem elas o convite e a revogação do acesso do profissional falham. Volte o servidor antes (ou aceite revogar indisponível).
-- O roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql desta versão cita a função: depois deste
-- rollback, use o roteiro da versão anterior (ou tire dele as linhas das duas funções).
-- Uma transação só.
BEGIN;

DROP FUNCTION IF EXISTS public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid);

COMMIT;
