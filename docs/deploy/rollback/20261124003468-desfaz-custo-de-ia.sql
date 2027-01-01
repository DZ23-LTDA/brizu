-- Desfaz a 20261124003468 (custo de IA). Volte o app ANTES: o novo grava as três medidas e soma por esta função.
-- Perde as medidas de áudio, voz e cache já gravadas; os tokens de texto ficam.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_plataforma_uso_de_ia(date);
DROP INDEX public.ai_usage_logs_created_idx;
ALTER TABLE public.ai_usage_logs
  DROP CONSTRAINT ai_usage_logs_medidas_validas,
  DROP COLUMN cached_tokens,
  DROP COLUMN audio_segundos,
  DROP COLUMN caracteres;

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003468';
  END IF;
END $$;

COMMIT;
