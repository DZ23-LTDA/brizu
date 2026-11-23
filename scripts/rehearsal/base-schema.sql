-- Minimal base schema for migration rehearsal
-- These tables must exist before quest228/quest229 can be applied

-- Create auth schema + uid() stub (Supabase-specific, needed for RLS policies)
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid AS $$
  SELECT NULL::uuid;
$$ LANGUAGE sql STABLE;

-- Create Supabase roles (needed for RLS policies TO authenticated)
DO $$ BEGIN
  CREATE ROLE authenticated;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE ROLE anon;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.shops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid()
);

CREATE TABLE IF NOT EXISTS public.shop_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  user_id uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  professional_id uuid,
  service_id uuid,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'confirmed',
  client_id uuid,
  google_event_id text,
  cancelled_at timestamptz,
  cancelled_by text,
  cancellation_reason text,
  rescheduled_at timestamptz,
  rescheduled_by text
);

CREATE TABLE IF NOT EXISTS public.professional_calendar_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid,
  access_token text,
  refresh_token text,
  calendar_id text DEFAULT 'primary',
  expires_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.professional_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid NOT NULL,
  service_id uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public.clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text,
  name text
);

CREATE TABLE IF NOT EXISTS public.calendar_busy_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid,
  start_time timestamptz,
  end_time timestamptz,
  source text DEFAULT 'google',
  google_event_id text
);

-- Enable RLS on appointments (existing table)
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;

-- Insert test data
INSERT INTO public.shops (id) VALUES ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11') ON CONFLICT DO NOTHING;
INSERT INTO public.shop_members (shop_id, user_id) VALUES 
  ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22')
ON CONFLICT DO NOTHING;
