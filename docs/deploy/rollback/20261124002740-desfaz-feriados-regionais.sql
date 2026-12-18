-- Desfaz 20261124002740 (feriados estaduais e municipais importados).
-- Primeiro o app (a versão sem as sugestões regionais em Funcionamento),
-- depois este SQL. Apaga a função de importação, as tabelas e os feriados
-- carregados (dado público da fonte; recarregável pelo roteiro). Os dias que
-- a dona já fechou ficam: são bloqueios em barber_schedule_blocks.
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
DROP FUNCTION IF EXISTS private.brizu_importar_feriados_regionais(integer, text, text, jsonb, jsonb);
DROP FUNCTION IF EXISTS private.brizu_data_br(text);
DROP TABLE IF EXISTS public.brizu_feriados_regionais_cargas;
DROP TABLE IF EXISTS public.brizu_feriados_regionais;
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002740';
  END IF;
END
$historico$;
COMMIT;
