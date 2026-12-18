-- Rollback da 20261124002950 (saúde da fila da troca de telefone, F23 B6):
-- tira a função de leitura. A fila e os dados dela não mudam.
-- Ordem: primeiro volte o app para uma versão SEM o item "troca_de_telefone" na
-- página de saúde da plataforma; senão o item fica "down" com "função ausente".
-- O roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql desta versão
-- cita a função: depois deste rollback, use o roteiro da versão anterior (ou
-- tire dele as 2 linhas de saude_da_troca_de_telefone).
BEGIN;

DROP FUNCTION IF EXISTS public.saude_da_troca_de_telefone();

COMMIT;
