-- Rollback da 20261124002920 (portão do envio, F27-10).
--
-- Publicar ANTES o app sem o portão (senão o envio de oferta e o pedido de
-- avaliação passam a falhar fechados: sem a função, ninguém recebe). Depois:
--   supabase migration repair --status applied 20261124002920
-- (sempre com a versão: sem ela o CLI reaplica a migração).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_pode_enviar_oferta(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_pode_pedir_avaliacao(uuid, uuid);

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002920';
  END IF;
END;
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
