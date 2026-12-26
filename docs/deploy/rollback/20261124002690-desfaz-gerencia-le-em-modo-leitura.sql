-- Desfaz 20261124002690 (a gerência lê cinco cadastros em modo de leitura).
-- Só remove as cinco políticas de leitura: nenhum dado muda. Depois disto a loja
-- em modo de leitura volta a ver Lembretes, Equipamentos, Tipos de serviço,
-- Promoções e Pacotes vendidos vazios (o defeito de antes); no modo normal nada
-- muda, a política FOR ALL de cada tabela continua dando a leitura.
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
DROP POLICY IF EXISTS "gerencia le lembretes" ON public.appointment_reminders;
DROP POLICY IF EXISTS "gerencia le equipamentos" ON public.equipment;
DROP POLICY IF EXISTS "gerencia le tipos de servico" ON public.service_categories;
DROP POLICY IF EXISTS "gerencia le pacotes" ON public.service_packages;
DROP POLICY IF EXISTS "gerencia le promocoes" ON public.shop_news;
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002690';
  END IF;
END
$historico$;
COMMIT;
