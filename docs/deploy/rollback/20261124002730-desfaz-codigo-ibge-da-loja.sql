-- Desfaz 20261124002730 (código IBGE do município da loja).
-- Primeiro o app (a versão sem a escolha do município em Configurações),
-- depois este SQL. Apaga shops.codigo_ibge (o código escolhido ou casado de
-- cada loja se perde; cidade e UF em texto ficam como estão), o gatilho, as
-- funções e a lista de municípios. Só pode rodar antes da 20261124002740
-- (feriados regionais), que usa o código IBGE.
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
DROP TRIGGER IF EXISTS trg_shops_codigo_ibge ON public.shops;
ALTER TABLE public.shops DROP COLUMN IF EXISTS codigo_ibge;
DROP FUNCTION IF EXISTS private.brizu_shops_codigo_ibge();
DROP FUNCTION IF EXISTS private.brizu_municipio_unico(text, text);
DROP TABLE IF EXISTS public.brizu_municipios;
DROP FUNCTION IF EXISTS private.brizu_normalizar_nome(text);
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002730';
  END IF;
END
$historico$;
COMMIT;
