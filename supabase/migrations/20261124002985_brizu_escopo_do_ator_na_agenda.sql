-- A6-0: o escopo do ator na agenda, UMA fonte só, legível pelo servidor.
--
-- A regra de quem pode agir numa agenda (dona/owner/admin/manager/reception/super_admin = 'operator'; o
-- profissional só na própria agenda, ativo = 'professional') mora em lock_appointment_actor_scope, que só a
-- escrita (book_appointment_admin_authorized) chama: o service_role não tem EXECUTE nela. A leitura de
-- horários livres (A5) tinha por isso uma cópia da regra em TypeScript, com um teste de deriva.
--
-- Este wrapper deixa o servidor perguntar à MESMA regra: devolve 'operator', 'professional' ou NULL (sem
-- direito: a regra original levanta 42501 com a mensagem not_authorized, que aqui vira NULL; qualquer outro erro, inclusive outro 42501, continua erro e quem
-- chama NÃO o trata como "sem direito"). Argumento nulo também dá NULL. Chama a original, então as travas
-- FOR SHARE e a regra são as mesmas, e mudar a regra lá muda aqui.
--
-- Só service_role executa (anon, authenticated e PUBLIC não): o ator vem da sessão que o servidor já
-- validou. Função nova: a ACL do corte (scripts/cutover/reconciliar-acl-funcoes.sql) foi regerada no mesmo
-- commit. Rollback: docs/deploy/rollback/20261124002985-desfaz-escopo-do-ator-na-agenda.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_escopo_do_ator_na_agenda(
  _actor_id uuid,
  _shop_id uuid,
  _professional_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id);
EXCEPTION
  WHEN insufficient_privilege THEN
    -- só o "sem direito" da regra (not_authorized) vira NULL; outro 42501 (privilégio ou configuração
    -- quebrados lá dentro) continua erro, para o servidor não confundir defeito com "sem direito"
    IF SQLERRM = 'not_authorized' THEN
      RETURN NULL;
    END IF;
    RAISE;
END;
$$;

COMMENT ON FUNCTION public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid) IS
  'Escopo do ator na agenda para o servidor: operator, professional ou NULL (sem direito). É lock_appointment_actor_scope (a regra única da escrita) com o 42501 virando NULL; só service_role executa.';

REVOKE ALL ON FUNCTION public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid) TO service_role;

COMMIT;
