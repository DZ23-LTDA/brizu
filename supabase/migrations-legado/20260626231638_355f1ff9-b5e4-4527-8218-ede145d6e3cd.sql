-- Remove public read policy that exposes sensitive shop columns to anon/authenticated
DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;

-- Revoke any SELECT grant (full or column-level) from anon on base table
REVOKE SELECT ON public.shops FROM anon;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT column_name
    FROM information_schema.column_privileges
    WHERE table_schema='public' AND table_name='shops'
      AND grantee='anon' AND privilege_type='SELECT'
  LOOP
    EXECUTE format('REVOKE SELECT (%I) ON public.shops FROM anon', r.column_name);
  END LOOP;
END$$;

-- Ensure marketplace_shops view runs with definer rights (NOT security_invoker)
-- so anonymous reads go through the view's owner privileges, not the caller's.
ALTER VIEW public.marketplace_shops SET (security_invoker = off);

-- Confirm anon can still read the safe public view
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;