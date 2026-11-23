-- Protect sensitive columns on public.shops from non-owner members.
-- Strategy: column-level REVOKE on authenticated/anon for sensitive cols,
-- plus a SECURITY DEFINER RPC that returns them only to owners/admins.

-- 1) Revoke SELECT on sensitive columns from authenticated and anon.
REVOKE SELECT (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM authenticated;
REVOKE SELECT (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM anon;

-- Make sure service_role keeps full access (no-op if already granted).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shops TO service_role;

-- Also revoke the same columns from UPDATE for non-owners-of-table.
-- (RLS still restricts row visibility; column grants harden cross-role leakage.)
REVOKE UPDATE (email, cnpj, legal_name, mp_preapproval_id, whatsapp_instance_name, whatsapp_instance)
  ON public.shops FROM anon;

-- 2) Owner/admin-only RPC exposing sensitive settings.
CREATE OR REPLACE FUNCTION public.get_shop_sensitive_settings(_shop_id uuid)
RETURNS TABLE(
  id uuid,
  email text,
  cnpj text,
  legal_name text,
  whatsapp_instance text,
  whatsapp_instance_name text,
  mp_preapproval_id text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.is_shop_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT s.id, s.email, s.cnpj, s.legal_name,
           s.whatsapp_instance, s.whatsapp_instance_name, s.mp_preapproval_id
      FROM public.shops s
     WHERE s.id = _shop_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shop_sensitive_settings(uuid) TO authenticated, service_role;