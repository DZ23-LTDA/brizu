-- F23 pendências, fatia 3, B6 (G0 aprovado pelo orquestrador em 2026-12-17,
-- migração 2950): a página de saúde da plataforma mostra a fila da troca de
-- telefone parada (private.brizu_troca_fichas_pendente, da 20261124002420). A
-- linha guarda o número novo até a troca chegar a todas as fichas; nada aqui
-- tira linha da fila.
-- public.saude_da_troca_de_telefone(): só contagens e idades, e o último erro
-- por LISTA FECHADA: a fila só grava 'ficha não chegou' ou um SQLSTATE (5
-- caracteres, da 2420); esses saem como estão e qualquer outro texto sai como
-- 'erro não classificado', para que nada livre (telefone, e-mail, nome, id)
-- chegue à página. Sem telefone, sem user_id. Só o service_role executa (a
-- página chama pelo servidor, com super_admin).
-- Rollback: docs/deploy/rollback/20261124002950-desfaz-saude-da-troca-de-telefone.sql
-- Prova: tests/sql/saude-da-troca-de-telefone.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.saude_da_troca_de_telefone()
RETURNS TABLE (
  pendentes integer,
  mais_antiga_horas numeric,
  com_muitas_tentativas integer,
  ultimo_erro text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT count(*)::integer,
         round((extract(epoch FROM now() - min(p.criado_em)) / 3600.0)::numeric, 1),
         (count(*) FILTER (WHERE p.tentativas >= 5))::integer,
         -- lista fechada: só o vocabulário que a 2420 grava sai como está
         (SELECT CASE
                   WHEN q.ultimo_erro = 'ficha não chegou' THEN q.ultimo_erro
                   WHEN q.ultimo_erro ~ '^[0-9A-Z]{5}$' THEN 'SQLSTATE ' || q.ultimo_erro
                   ELSE 'erro não classificado'
                 END
            FROM private.brizu_troca_fichas_pendente AS q
           WHERE q.ultimo_erro IS NOT NULL
           ORDER BY q.tentado_em DESC NULLS LAST, q.criado_em DESC
           LIMIT 1)
    FROM private.brizu_troca_fichas_pendente AS p
$$;

COMMENT ON FUNCTION public.saude_da_troca_de_telefone() IS
  'Brizu F23 (B6): fila da troca de telefone para a página de saúde. Só contagens, idade da mais antiga em horas, quantas com 5 tentativas ou mais e o último erro por lista fechada (ficha não chegou, SQLSTATE ou erro não classificado). Sem telefone nem conta. Só o service_role.';
ALTER FUNCTION public.saude_da_troca_de_telefone() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.saude_da_troca_de_telefone() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saude_da_troca_de_telefone() TO service_role;

COMMIT;
