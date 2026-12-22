-- Rollback da 20261124002985: remove o wrapper do escopo do ator. Antes, a leitura de horários livres
-- (getHorariosLivresParaAgendar) precisa voltar à cópia da regra em TypeScript (escopo-do-ator.server.ts,
-- do commit A5), senão ela perde a autorização: desfaça o deploy do código primeiro.
-- Depois do rollback, tire do scripts/cutover/reconciliar-acl-funcoes.sql as duas linhas dessa função (ou
-- regere o roteiro sobre o banco já revertido), senão o reconciliador falha ao não achá-la.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid);

COMMIT;
