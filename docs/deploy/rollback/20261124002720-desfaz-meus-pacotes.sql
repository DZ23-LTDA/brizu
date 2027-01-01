-- Desfaz 20261124002720 (pacotes do próprio cliente em /app/pacotes).
-- Primeiro o app (a versão que lia client_packages pela RLS), depois este SQL:
-- o app novo chama a função e, sem ela, /app/pacotes mostra "Não foi possível
-- carregar seus pacotes" (nenhum dado errado aparece).
-- Leitura pura: a função não guarda estado, nada se perde.
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
-- Revert definitivo: tirar também o arquivo da migração e a versão 2720 da
-- lista do docs/deploy/pre-voo-migracoes.sql, e regerar
-- scripts/cutover/reconciliar-acl-funcoes.sql (ele cita a função); até lá o pré-voo acusa a 2720 como
-- faltando, de propósito (o banco não tem a função que o código espera).
BEGIN;
DROP FUNCTION IF EXISTS public.brizu_meus_pacotes();
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002720';
  END IF;
END
$historico$;
COMMIT;
