-- Minimal supporting columns for the exact shared validator migration.
-- Full booking RPC/RLS is exercised separately by the schema-restore suite.
ALTER TABLE public.shops
  ADD COLUMN timezone text DEFAULT 'America/Sao_Paulo',
  ADD COLUMN marketplace_visible boolean DEFAULT true;
ALTER TABLE public.services
  ADD COLUMN price numeric DEFAULT 50,
  ADD COLUMN duration_minutes integer DEFAULT 60;
ALTER TABLE public.business_hours
  ADD COLUMN weekday smallint DEFAULT extract(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1),
  ADD COLUMN break_start time,
  ADD COLUMN break_end time;

CREATE FUNCTION public.dz23_shop_ready_for_booking(_shop_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $$ SELECT ready FROM public.shop_ready_for_bookings(_shop_id) $$;
