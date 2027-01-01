-- Desfaz 20261124002680 (lista de Recebimentos e receita da Sofia só da dona, R24 B+C).
-- Primeiro o app (a versão que lê a lista pela RLS e a receita direto de
-- appointments), depois este SQL: o app novo chama as duas funções e, sem elas,
-- a lista de Recebimentos mostra "Não foi possível carregar" e a Sofia responde
-- que não conseguiu consultar o faturamento (nenhum número errado sai).
-- Leitura pura: as funções não guardam estado, nada se perde.
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
DROP FUNCTION IF EXISTS public.brizu_financeiro_recebimentos_lista(uuid, timestamp with time zone, timestamp with time zone, uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_sofia_receita_atendimentos(uuid, timestamp with time zone);
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002680';
  END IF;
END
$historico$;
COMMIT;
