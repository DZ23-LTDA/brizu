-- Rollback Migration 216 (quest216-backend-contracts) — REHEARSAL ONLY.
-- Restaura o baseline 215 removendo apenas objetos criados pela 216.
BEGIN;

-- pg_cron jobs (best-effort: cron pode não existir no ambiente)
DO $$ BEGIN PERFORM cron.unschedule('quest-blog-daily'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('quest-idempotency-cleanup'); EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- Função pública do contador de views
DROP FUNCTION IF EXISTS public.increment_blog_view(uuid);

-- Policies criadas pela 216
DROP POLICY IF EXISTS calendar_busy_blocks_read ON public.calendar_busy_blocks;
DROP POLICY IF EXISTS pix_charges_member_insert ON public.pix_charges;
DROP POLICY IF EXISTS pix_charges_member_read ON public.pix_charges;
DROP POLICY IF EXISTS blog_posts_public_read ON public.blog_posts;

-- Tabelas novas (FKs internas primeiro via CASCADE)
DROP TABLE IF EXISTS public.blog_generation_runs CASCADE;
DROP TABLE IF EXISTS public.calendar_busy_blocks CASCADE;
DROP TABLE IF EXISTS public.google_connect_invites CASCADE;
DROP TABLE IF EXISTS public.pix_charges CASCADE;
DROP TABLE IF EXISTS public.idempotency_keys CASCADE;

-- Índices novos em tabelas pré-existentes
DROP INDEX IF EXISTS public.blog_posts_slug_brand_idx;
DROP INDEX IF EXISTS public.blog_posts_public_list_idx;

-- Colunas adicionadas em blog_posts
ALTER TABLE public.blog_posts
  DROP COLUMN IF EXISTS content_origin,
  DROP COLUMN IF EXISTS brand,
  DROP COLUMN IF EXISTS vertical,
  DROP COLUMN IF EXISTS scheduled_for,
  DROP COLUMN IF EXISTS generation_run_id,
  DROP COLUMN IF EXISTS failure_reason,
  DROP COLUMN IF EXISTS generation_metadata,
  DROP COLUMN IF EXISTS cover_alt,
  DROP COLUMN IF EXISTS canonical_url;

-- Coluna adicionada em integration_providers
ALTER TABLE public.integration_providers DROP COLUMN IF EXISTS credentials_enc;

-- Colunas adicionadas em professional_calendar_tokens
ALTER TABLE public.professional_calendar_tokens
  DROP COLUMN IF EXISTS calendar_name,
  DROP COLUMN IF EXISTS mode,
  DROP COLUMN IF EXISTS state,
  DROP COLUMN IF EXISTS last_synced_at,
  DROP COLUMN IF EXISTS error_message,
  DROP COLUMN IF EXISTS access_token_enc,
  DROP COLUMN IF EXISTS refresh_token_enc;

COMMIT;
