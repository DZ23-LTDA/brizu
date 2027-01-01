-- Desfaz 20261124003260 (fuso sugerido pelo município e confirmado pela loja).
-- Primeiro o app (a versão que não lê fuso_escolhido nem fuso_confirmado_em), depois este SQL.
-- Apaga as respostas das lojas (fuso_escolhido e fuso_confirmado_em); shops.timezone não muda.
-- Só roda antes da troca do fuso por loja: recusa se a trava do fuso único já saiu ou se outra função
-- usa estas colunas. Nesse caso, desfaça primeiro as migrações seguintes.
-- Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.brizu_confirmar_fuso_da_loja(uuid, text);
DROP TRIGGER IF EXISTS trg_shops_fuso_confirmado ON public.shops;
DROP FUNCTION IF EXISTS private.brizu_shops_fuso_confirmado();
DO $guarda$
DECLARE
  _outras text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_timezone_unico_chk'
  ) THEN
    RAISE EXCEPTION 'a troca do fuso por loja já foi aplicada: desfaça-a antes desta';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO _outras
    FROM pg_proc AS p
   WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
     AND p.prosrc ~ 'fuso_(escolhido|confirmado_em)';
  IF _outras IS NOT NULL THEN
    RAISE EXCEPTION 'ainda usam o fuso confirmado: %. Desfaça antes as migrações delas', _outras;
  END IF;
END
$guarda$;
ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_fuso_confirmado_chk,
  DROP CONSTRAINT IF EXISTS shops_fuso_escolhido_chk,
  DROP COLUMN IF EXISTS fuso_confirmado_em,
  DROP COLUMN IF EXISTS fuso_escolhido;
ALTER TABLE public.brizu_municipios DROP COLUMN IF EXISTS fuso;
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003260';
  END IF;
END
$historico$;
COMMIT;
