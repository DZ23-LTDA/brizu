-- The detailed plan-state RPC exposes billing status and trial timestamps for
-- any shop UUID. Dashboard callers are authenticated; SECURITY DEFINER helper
-- functions used by RLS continue to call this function as their owner.
REVOKE ALL ON FUNCTION public.dz23_plan_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dz23_plan_state(uuid) TO authenticated, service_role;

DO $guard$
BEGIN
  IF has_function_privilege('anon', 'public.dz23_plan_state(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not execute dz23_plan_state(uuid)';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.dz23_plan_state(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must execute dz23_plan_state(uuid)';
  END IF;
END;
$guard$;
