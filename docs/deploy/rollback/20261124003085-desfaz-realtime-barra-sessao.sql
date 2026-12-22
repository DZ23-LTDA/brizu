-- Desfaz 20261124003085 (Realtime para de entregar à sessão apagada).
-- Volta ao comportamento de antes: o aparelho inscrito segue recebendo até o JWT
-- expirar (600 s). Não depende do app: pode rodar a qualquer momento.
-- URGÊNCIA (logout lento ou Realtime recusando inscrições de quem está logado):
-- os dois DROP TRIGGER abaixo já bastam.

BEGIN;

DO $desfazer$
BEGIN
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS brizu_realtime_tira_sessoes_apagadas ON auth.sessions;
  END IF;
  IF to_regclass('realtime.subscription') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS brizu_realtime_recusa_sessao_apagada ON realtime.subscription;
  END IF;
END
$desfazer$;

DROP FUNCTION IF EXISTS private.brizu_realtime_tira_sessoes_apagadas();
DROP FUNCTION IF EXISTS private.brizu_realtime_recusa_sessao_apagada();
DROP FUNCTION IF EXISTS private.brizu_realtime_ligar_gatilhos();

DO $conferir$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger t
              WHERE NOT t.tgisinternal
                AND t.tgname IN ('brizu_realtime_tira_sessoes_apagadas',
                                 'brizu_realtime_recusa_sessao_apagada')) THEN
    RAISE EXCEPTION 'um gatilho de sessão apagada continua no banco';
  END IF;
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003085';
  END IF;
END
$conferir$;

COMMIT;
