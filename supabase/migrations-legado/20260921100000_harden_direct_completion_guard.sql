-- PostgREST exposes the complete JWT as request.jwt.claims on current releases.
-- Keep the legacy scalar GUC for older deployments and use current_user as the
-- authoritative database-role boundary. The SECURITY DEFINER completion RPC
-- runs as supabase_admin/service authority and remains allowed.

BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_direct_appointment_completion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_claim_role text := nullif(current_setting('request.jwt.claim.role', true), '');
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
BEGIN
  IF v_claim_role IS NULL AND v_claims IS NOT NULL THEN
    BEGIN
      v_claim_role := v_claims::jsonb ->> 'role';
    EXCEPTION
      WHEN invalid_text_representation THEN
        v_claim_role := NULL;
    END;
  END IF;

  IF new.status::text = 'completed'
     AND old.status::text IS DISTINCT FROM 'completed'
     AND (
       current_user = 'authenticated'
       OR v_claim_role = 'authenticated'
     ) THEN
    RAISE EXCEPTION 'complete_via_server_operation';
  END IF;

  RETURN new;
END;
$function$;

REVOKE ALL ON FUNCTION public.prevent_direct_appointment_completion()
  FROM PUBLIC, anon, authenticated;

DO $verify$
DECLARE
  v_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.appointments'::regclass
      AND tgname = 'appointments_require_atomic_completion'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'direct_completion_trigger_missing';
  END IF;

  SELECT pg_get_functiondef('public.prevent_direct_appointment_completion()'::regprocedure)
    INTO v_definition;

  IF v_definition NOT LIKE '%request.jwt.claims%'
     OR v_definition NOT LIKE '%current_user = ''authenticated''%' THEN
    RAISE EXCEPTION 'direct_completion_guard_hardening_verification_failed';
  END IF;
END;
$verify$;

COMMIT;
