-- Desfaz 20261124003080 (Storage recusa token de sessão apagada).
-- Volta ao comportamento de antes: o Storage aceita o token antigo até ele
-- expirar (600 s). Não depende do app: pode rodar a qualquer momento.

BEGIN;

DO $desfazer$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Sessão encerrada não usa arquivos" ON storage.objects;
  END IF;
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Sessão encerrada não vê os buckets" ON storage.buckets;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'storage'
                AND policyname IN ('Sessão encerrada não usa arquivos',
                                   'Sessão encerrada não vê os buckets')) THEN
    RAISE EXCEPTION 'as políticas de sessão encerrada continuam no Storage';
  END IF;
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003080';
  END IF;
END
$desfazer$;

COMMIT;
