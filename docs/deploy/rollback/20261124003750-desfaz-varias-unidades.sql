-- Desfaz a 20261124003750 (várias unidades). Ordem: o app anterior antes do banco.
-- As unidades criadas continuam existindo.
-- Para aplicar a 003750 de novo depois disto: tire a versão 20261124003750 de supabase_migrations.schema_migrations.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

DROP FUNCTION public.brizu_resumo_das_unidades(date, date);

COMMIT;
