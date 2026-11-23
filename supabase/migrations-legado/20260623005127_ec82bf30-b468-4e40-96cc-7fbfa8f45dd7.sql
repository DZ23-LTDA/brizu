
-- Drop broad anon SELECT policies on base tables
DROP POLICY IF EXISTS "Pro: anon read" ON public.professionals;
DROP POLICY IF EXISTS "Srv: public read" ON public.services;
DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;

-- Revoke any column-level/full SELECT grants from anon on base tables
REVOKE SELECT ON public.professionals FROM anon;
REVOKE SELECT ON public.services FROM anon;
REVOKE SELECT ON public.shops FROM anon;

-- Grant SELECT on safe public views
GRANT SELECT ON public.public_professionals TO anon, authenticated;
GRANT SELECT ON public.public_services TO anon, authenticated;
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
