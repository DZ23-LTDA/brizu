-- ============================================================
-- Migration 216 — QUEST: Backend Contract Implementation (pós-215)
-- Somente schema ADICIONAL. Não altera objetos de 1–215.
-- Alvo: contratos src/lib/contracts (37 endpoints) §2–§25.
-- ============================================================

-- ------------------------------------------------------------
-- 1) Idempotência (regra de contrato: header Idempotency-Key)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  key text PRIMARY KEY,
  scope text NOT NULL,
  response_status integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX IF NOT EXISTS idempotency_keys_expires_idx
  ON public.idempotency_keys (expires_at);

-- ------------------------------------------------------------
-- 2) Google Calendar por profissional (§2–§6)
-- ------------------------------------------------------------
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN calendar_name text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN mode text NOT NULL DEFAULT 'GOOGLE_SYNC';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN state text NOT NULL DEFAULT 'CONNECTED';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN last_synced_at timestamptz;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN error_message text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
-- Tokens somente criptografados at rest (§4). Envelope enc1:iv:tag:ciphertext.
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN access_token_enc text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.professional_calendar_tokens ADD COLUMN refresh_token_enc text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- Convite seguro para profissional SEM login DZ23 (§3)
CREATE TABLE IF NOT EXISTS public.google_connect_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id uuid NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  created_by uuid,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','USED','EXPIRED','REVOKED')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS google_connect_invites_token_hash_idx
  ON public.google_connect_invites (token_hash);
CREATE INDEX IF NOT EXISTS google_connect_invites_professional_idx
  ON public.google_connect_invites (professional_id, status);

-- Busy Google (privacidade: só início/fim — §5)
CREATE TABLE IF NOT EXISTS public.calendar_busy_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  start_time timestamptz NOT NULL,
  end_time timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'GOOGLE',
  synced_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_busy_blocks_valid CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS calendar_busy_blocks_professional_window_idx
  ON public.calendar_busy_blocks (professional_id, start_time, end_time);

-- ------------------------------------------------------------
-- 3) Blog multivertical + geração IA (§18–§25)
-- ------------------------------------------------------------
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN content_origin text NOT NULL DEFAULT 'EDITORIAL';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN brand text NOT NULL DEFAULT 'DZ23_BARBER';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN vertical text NOT NULL DEFAULT 'BARBERSHOP';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN scheduled_for timestamptz;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN generation_run_id uuid;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN failure_reason text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN generation_metadata jsonb;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN cover_alt text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.blog_posts ADD COLUMN canonical_url text;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS blog_posts_public_list_idx
  ON public.blog_posts (brand, vertical, status, published_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS blog_posts_slug_brand_idx
  ON public.blog_posts (brand, slug);

CREATE TABLE IF NOT EXISTS public.blog_generation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL,
  vertical text NOT NULL DEFAULT 'BARBERSHOP',
  trigger text NOT NULL DEFAULT 'SCHEDULER'
    CHECK (trigger IN ('SCHEDULER','MANUAL')),
  status text NOT NULL DEFAULT 'RUNNING'
    CHECK (status IN ('RUNNING','SUCCESS','FAILED','SKIPPED')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_message text,
  post_id uuid REFERENCES public.blog_posts(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS blog_generation_runs_brand_day_idx
  ON public.blog_generation_runs (brand, started_at DESC);
-- Máximo 1 publicação diária por brand (§25): unicidade de sucesso por dia.
-- AT TIME ZONE 'UTC' fixo ⇒ expressão imutável (exigência de índice).
CREATE UNIQUE INDEX IF NOT EXISTS blog_generation_runs_one_success_per_day_idx
  ON public.blog_generation_runs (brand, date(started_at AT TIME ZONE 'UTC'))
  WHERE status = 'SUCCESS';

DO $$ BEGIN
  ALTER TABLE public.blog_generation_runs
    ADD CONSTRAINT blog_generation_runs_post_fk_check
    CHECK (status <> 'SUCCESS' OR post_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ------------------------------------------------------------
-- 4) Woovi / OpenPix PIX (§16)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pix_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  plan_code text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  correlation_id text NOT NULL,
  gateway_charge_id text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','paid','failed','past_due','cancelled','refunded')),
  br_code text,
  qr_code_image text,
  expires_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pix_charges_correlation_idx
  ON public.pix_charges (correlation_id);
CREATE INDEX IF NOT EXISTS pix_charges_shop_status_idx
  ON public.pix_charges (shop_id, status, created_at DESC);

-- ------------------------------------------------------------
-- 5) Meta BYOC: credenciais de tenant (§10)
--    accessToken/appSecret SEMPRE criptografados (enc1:...)
-- ------------------------------------------------------------
DO $$ BEGIN
  ALTER TABLE public.integration_providers ADD COLUMN credentials_enc jsonb;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- ------------------------------------------------------------
-- 6) RLS: deny-all por padrão; backend acessa via service_role.
--    Exceção pública: leitura de blog publicado (contratos GET public).
-- ------------------------------------------------------------
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.google_connect_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calendar_busy_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blog_generation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pix_charges ENABLE ROW LEVEL SECURITY;

-- Blog público: visitante lê somente o que está publicado.
DO $$ BEGIN
  CREATE POLICY blog_posts_public_read ON public.blog_posts
    FOR SELECT TO anon, authenticated
    USING (status = 'published' AND published_at IS NOT NULL AND published_at <= now());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Membros da loja lêem/gerenciam as cobranças PIX do próprio tenant.
DO $$ BEGIN
  CREATE POLICY pix_charges_member_read ON public.pix_charges
    FOR SELECT TO authenticated
    USING (public.is_shop_member(shop_id, auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY pix_charges_member_insert ON public.pix_charges
    FOR INSERT TO authenticated
    WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Busy blocks: o próprio profissional ou membro da loja lê só start/end via API
-- (a API nunca expõe título/descrição — privacidade §5).
DO $$ BEGIN
  CREATE POLICY calendar_busy_blocks_read ON public.calendar_busy_blocks
    FOR SELECT TO authenticated
    USING (
      EXISTS (
        SELECT 1 FROM public.professionals p
        WHERE p.id = professional_id
          AND (p.user_id = auth.uid() OR public.is_shop_member(p.shop_id, auth.uid()))
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ------------------------------------------------------------
-- 7) Housekeeping pg_cron (Core scheduler — §25)
-- ------------------------------------------------------------
DO $$ BEGIN
  PERFORM cron.schedule(
    'quest-idempotency-cleanup',
    '17 3 * * *',
    $cron$DELETE FROM public.idempotency_keys WHERE expires_at < now()$cron$
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;

-- Contador de views do blog (usado pela rota pública /api/public/blog/:slug).
CREATE OR REPLACE FUNCTION public.increment_blog_view(_post_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.blog_posts SET views_count = views_count + 1 WHERE id = _post_id;
$$;
GRANT EXECUTE ON FUNCTION public.increment_blog_view(uuid) TO anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 8) Scheduler diário do blog (§25) — pg_cron + pg_net, NO CORE.
-- O segredo BLOG_CRON_SECRET deve existir no Vault; sem ele o endpoint
-- responde 503 e o job vira no-op seguro.
-- ------------------------------------------------------------
DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_net;
EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$
DECLARE
  _secret text;
BEGIN
  SELECT decrypted_secret INTO _secret
  FROM vault.decrypted_secrets
  WHERE name = 'BLOG_CRON_SECRET'
  LIMIT 1;

  PERFORM cron.schedule(
    'quest-blog-daily',
    '5 8 * * *',
    $cron$
      SELECT net.http_post(
        url := 'https://www.dz23barber.com.br/api/public/hooks/blog-cron',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || COALESCE(
            (SELECT decrypted_secret FROM vault.decrypted_secrets
             WHERE name = 'BLOG_CRON_SECRET' LIMIT 1), '')
        ),
        body := '{}'::jsonb
      );
    $cron$
  );
EXCEPTION WHEN OTHERS THEN NULL; END $$;
