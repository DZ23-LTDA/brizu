-- ROLLBACK da 20261124002770 (F27-6 fatia 5, "escolher primeiro o profissional").
--
-- ORDEM NO DEPLOY: primeiro volte o APP para o commit anterior (o app desta
-- migração chama as duas funções abaixo); depois rode este arquivo como
-- postgres:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <este arquivo>
--
-- O que volta: todas as lojas passam a começar pelo serviço e as duas funções
-- saem. A coluna shops.booking_start_with_professional e a coluna de mesmo nome
-- nas visões FICAM, de propósito: são aditivas, o app anterior as ignora, e
-- tirar coluna de visão exigiria derrubar e recriar as visões que dependem dela.
-- A escolha de cada loja se perde: se a migração voltar, ligue de novo quem
-- tinha ligado (liste antes: select id, slug from public.shops
-- where booking_start_with_professional;).
--
-- O histórico de migrações (supabase_migrations.schema_migrations) perde a versão
-- para a migração poder ser aplicada de novo.
BEGIN;
SET LOCAL lock_timeout = '15s';

UPDATE public.shops
   SET booking_start_with_professional = false
 WHERE booking_start_with_professional;

DROP FUNCTION IF EXISTS public.brizu_definir_inicio_pelo_profissional(uuid, boolean);
DROP FUNCTION IF EXISTS public.list_public_booking_team(uuid);

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002770';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
