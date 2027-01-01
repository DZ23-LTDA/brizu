-- Desfaz 20261124002710 (política de cancelamento nasce desligada; a recepção
-- lê os lembretes). Primeiro o app (a versão em que a tela de Lembretes não
-- deixa a recepção editar continua funcionando sem isto: só volta a ver vazio),
-- depois este SQL.
-- Volta o DEFAULT true de barber_cancellation_policies.enabled (as linhas que
-- existem não mudam) e troca "equipe le lembretes" por "gerencia le lembretes"
-- (recriada com o mesmo texto do CREATE POLICY da 20261124002690): a recepção
-- volta a não ler os lembretes. Nenhum dado
-- muda. A versão sai do histórico de migrações (se a tabela existir), senão o
-- pré-voo acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
ALTER TABLE public.barber_cancellation_policies ALTER COLUMN enabled SET DEFAULT true;
DROP POLICY IF EXISTS "equipe le lembretes" ON public.appointment_reminders;
DROP POLICY IF EXISTS "gerencia le lembretes" ON public.appointment_reminders;
CREATE POLICY "gerencia le lembretes" ON public.appointment_reminders
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002710';
  END IF;
END
$historico$;
COMMIT;
