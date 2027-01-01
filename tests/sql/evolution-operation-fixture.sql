-- Minimal shared schema for the Evolution operation migrations in disposable PG17.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;

ALTER TABLE public.shops
  ADD COLUMN whatsapp_instance_name text,
  ADD COLUMN whatsapp_status text NOT NULL DEFAULT 'disconnected';

CREATE TABLE public.shop_secrets (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  evolution_webhook_secret text,
  ai_system_prompt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.shop_secrets TO service_role;
