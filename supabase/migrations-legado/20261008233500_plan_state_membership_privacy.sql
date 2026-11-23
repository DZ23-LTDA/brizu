-- Keep detailed billing/trial state private to the shop's members.
-- SECURITY DEFINER is required because callers must not receive direct access to
-- subscription_overrides. The caller check runs before any billing rows are read.
CREATE OR REPLACE FUNCTION public.dz23_plan_state(_shop_id uuid)
RETURNS TABLE(
  vertical text, tier text, status text, trial_ends_at timestamptz,
  in_trial boolean, access text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH caller_authorized AS (
    SELECT
      coalesce(auth.role(), '') = 'service_role'
      OR session_user IN ('supabase_admin', 'postgres')
      OR EXISTS (
        SELECT 1
        FROM public.shops owner_shop
        WHERE owner_shop.id = _shop_id
          AND owner_shop.owner_id = auth.uid()
      )
      OR EXISTS (
        SELECT 1
        FROM public.shop_members member
        WHERE member.shop_id = _shop_id
          AND member.user_id = auth.uid()
      ) AS allowed
  ),
  s AS (
    SELECT sh.id, sh.business_type, sh.plan_status, sh.trial_ends_at, sh.plan_expires_at,
           public.dz23_vertical_for_business_type(sh.business_type) AS vertical
    FROM public.shops sh
    WHERE sh.id = _shop_id
      AND (SELECT allowed FROM caller_authorized)
  ),
  eff AS (
    SELECT effective.*
    FROM s
    CROSS JOIN LATERAL public.get_effective_plan(s.id) effective
    LIMIT 1
  ),
  cancel_override AS (
    SELECT true AS canceled
    FROM s
    JOIN public.subscription_overrides o ON o.shop_id = s.id
    WHERE o.active
      AND o.action = 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  )
  SELECT
    s.vertical,
    lower(coalesce(eff.plan, 'free')) AS tier,
    CASE WHEN (SELECT canceled FROM cancel_override) THEN 'canceled'
         ELSE lower(coalesce(s.plan_status, 'active')) END AS status,
    s.trial_ends_at,
    (s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now()) AS in_trial,
    CASE
      WHEN (SELECT canceled FROM cancel_override) THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('canceled', 'cancelled') THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status, 'active')) = 'past_due'
        THEN CASE WHEN s.plan_expires_at IS NULL OR s.plan_expires_at > now() - interval '7 days'
                  THEN 'GRACE' ELSE 'RESTRICTED' END
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
        THEN 'FULL'
      WHEN s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now() THEN 'TRIAL'
      ELSE 'RESTRICTED'
    END AS access
  FROM s
  LEFT JOIN eff ON true;
$function$;

REVOKE ALL ON FUNCTION public.dz23_plan_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dz23_plan_state(uuid) TO authenticated, service_role;

-- This lower-level helper has no caller authorization of its own. Keep it
-- available only to trusted definer functions and the service role.
REVOKE ALL ON FUNCTION public.get_effective_plan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_effective_plan(uuid) TO service_role;

DO $guard$
DECLARE
  definition text := pg_get_functiondef('public.dz23_plan_state(uuid)'::regprocedure);
BEGIN
  IF has_function_privilege('anon', 'public.dz23_plan_state(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not execute dz23_plan_state(uuid)';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.dz23_plan_state(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must execute dz23_plan_state(uuid)';
  END IF;
  IF has_function_privilege('authenticated', 'public.get_effective_plan(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not execute get_effective_plan(uuid)';
  END IF;
  IF position('auth.uid()' IN definition) = 0
     OR position('shop_members' IN definition) = 0 THEN
    RAISE EXCEPTION 'dz23_plan_state must enforce caller membership';
  END IF;
END;
$guard$;
