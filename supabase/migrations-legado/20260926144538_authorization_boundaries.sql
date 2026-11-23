-- Shared authorization boundaries for DZ23 Barber and DZ23 Beleza.
--
-- Keep public.is_shop_owner as the compatibility predicate for owner-or-admin
-- operational flows. Financial, credential, membership and billing surfaces
-- use the stricter primary-owner predicate introduced here.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.shop_is_bookable(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.shops s
     WHERE s.id = _shop_id
       AND s.marketplace_visible = true
       AND s.plan_status = 'active'
       AND s.bookings_enabled = true
  );
$function$;

REVOKE ALL ON FUNCTION private.shop_is_bookable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.shop_is_bookable(uuid) FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.shop_is_bookable(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_shop_primary_owner(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND EXISTS (
    SELECT 1
      FROM public.shops s
     WHERE s.id = _shop_id
       AND s.owner_id = _user_id
  );
$function$;

REVOKE ALL ON FUNCTION public.is_shop_primary_owner(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_shop_primary_owner(uuid, uuid)
  FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_shop_primary_owner(uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.is_shop_owner(uuid, uuid) IS
  'Compatibility authorization predicate: primary owner or shop_members role owner/admin.';
COMMENT ON FUNCTION public.is_shop_primary_owner(uuid, uuid) IS
  'Strict authorization predicate: only shops.owner_id for the authenticated caller.';

CREATE OR REPLACE FUNCTION public.shop_is_bookable(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT private.shop_is_bookable(_shop_id);
$function$;

REVOKE ALL ON FUNCTION public.shop_is_bookable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shop_is_bookable(uuid) FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_is_bookable(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.shop_is_not_canceled(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shop_is_not_canceled(uuid) FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_is_not_canceled(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(uuid)
  FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid) TO service_role;

DROP POLICY IF EXISTS "business_hours public read scoped" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours published read" ON public.business_hours;
REVOKE SELECT ON TABLE public.business_hours FROM anon;
GRANT SELECT ON TABLE public.business_hours TO authenticated;

DROP POLICY IF EXISTS "business_hours members read" ON public.business_hours;
CREATE POLICY "business_hours members read"
  ON public.business_hours
  FOR SELECT
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;
CREATE POLICY "Cli: public booking self insert"
  ON public.clients
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (auth_user_id = auth.uid() OR user_id = auth.uid())
    AND private.shop_is_bookable(shop_id)
  );

DROP POLICY IF EXISTS "Members: owner write" ON public.shop_members;
DROP POLICY IF EXISTS "Members: primary owner write" ON public.shop_members;
CREATE POLICY "Members: primary owner write"
  ON public.shop_members
  FOR ALL
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "Shop owners manage own secrets" ON public.shop_secrets;
DROP POLICY IF EXISTS "Shop primary owner manages own secrets" ON public.shop_secrets;
CREATE POLICY "Shop primary owner manages own secrets"
  ON public.shop_secrets
  FOR ALL
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "Comm: owner write" ON public.commissions;
DROP POLICY IF EXISTS "Comm: primary owner write" ON public.commissions;
CREATE POLICY "Comm: primary owner write"
  ON public.commissions
  FOR ALL
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "customer_payments: owners read" ON public.customer_payments;
DROP POLICY IF EXISTS "customer_payments: primary owner read" ON public.customer_payments;
CREATE POLICY "customer_payments: primary owner read"
  ON public.customer_payments
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "ledger: owners insert" ON public.financial_ledger_entries;
DROP POLICY IF EXISTS "ledger: primary owner insert" ON public.financial_ledger_entries;
CREATE POLICY "ledger: primary owner insert"
  ON public.financial_ledger_entries
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "ledger: owners read" ON public.financial_ledger_entries;
DROP POLICY IF EXISTS "ledger: primary owner read" ON public.financial_ledger_entries;
CREATE POLICY "ledger: primary owner read"
  ON public.financial_ledger_entries
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "provider_events: owners read" ON public.payment_provider_events;
DROP POLICY IF EXISTS "provider_events: primary owner read" ON public.payment_provider_events;
CREATE POLICY "provider_events: primary owner read"
  ON public.payment_provider_events
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "refunds: owners insert" ON public.payment_refunds;
DROP POLICY IF EXISTS "refunds: primary owner insert" ON public.payment_refunds;
CREATE POLICY "refunds: primary owner insert"
  ON public.payment_refunds
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "refunds: owners read" ON public.payment_refunds;
DROP POLICY IF EXISTS "refunds: primary owner read" ON public.payment_refunds;
CREATE POLICY "refunds: primary owner read"
  ON public.payment_refunds
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "settlements: owners read" ON public.payment_settlements;
DROP POLICY IF EXISTS "settlements: primary owner read" ON public.payment_settlements;
CREATE POLICY "settlements: primary owner read"
  ON public.payment_settlements
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "tenant_payment_accounts: owners read" ON public.tenant_payment_accounts;
DROP POLICY IF EXISTS "tenant_payment_accounts: primary owner read" ON public.tenant_payment_accounts;
CREATE POLICY "tenant_payment_accounts: primary owner read"
  ON public.tenant_payment_accounts
  FOR SELECT
  TO authenticated
  USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "ip_owner_only" ON public.integration_providers;
DROP POLICY IF EXISTS "ip_primary_owner_only" ON public.integration_providers;
CREATE POLICY "ip_primary_owner_only"
  ON public.integration_providers
  FOR ALL
  TO authenticated
  USING (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  )
  WITH CHECK (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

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
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_shop_primary_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id, s.email, s.cnpj, s.legal_name,
         s.whatsapp_instance, s.whatsapp_instance_name, s.mp_preapproval_id
    FROM public.shops s
   WHERE s.id = _shop_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_shop_sensitive_settings(uuid)
  FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_shop_sensitive_settings(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.request_refund(
  _shop_id uuid,
  _appointment_id uuid,
  _amount_cents integer,
  _reason text,
  _provider text DEFAULT 'manual'::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  _refund_id uuid;
  _appt_shop uuid;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT (
       auth.uid() IS NOT NULL
       AND public.is_shop_primary_owner(_shop_id, auth.uid())
     ) THEN
    RAISE EXCEPTION 'forbidden: apenas o dono principal da loja pode solicitar reembolso'
      USING ERRCODE = '42501';
  END IF;

  IF _amount_cents IS NULL OR _amount_cents <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  IF _appointment_id IS NOT NULL THEN
    SELECT shop_id INTO _appt_shop
      FROM public.appointments
     WHERE id = _appointment_id;
    IF _appt_shop IS NULL THEN
      RAISE EXCEPTION 'appointment_not_found';
    END IF;
    IF _appt_shop <> _shop_id THEN
      RAISE EXCEPTION 'appointment_tenant_mismatch';
    END IF;
  END IF;

  INSERT INTO public.payment_refunds
    (shop_id, appointment_id, provider, amount_cents, reason, status, requested_by)
  VALUES
    (_shop_id, _appointment_id, _provider, _amount_cents, _reason, 'requested', auth.uid())
  RETURNING id INTO _refund_id;

  INSERT INTO public.financial_ledger_entries
    (shop_id, entry_type, amount_cents, source_table, source_id, description, recorded_by)
  VALUES
    (_shop_id, 'refund', -_amount_cents, 'payment_refunds', _refund_id, _reason, auth.uid());

  INSERT INTO public.audit_logs
    (shop_id, actor_id, action, entity_type, entity_id, metadata)
  VALUES
    (_shop_id, auth.uid(), 'refund.requested', 'payment_refunds', _refund_id,
     jsonb_build_object('amount_cents', _amount_cents, 'provider', _provider));

  RETURN _refund_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.request_refund(uuid, uuid, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.request_refund(uuid, uuid, integer, text, text)
  FROM anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_refund(uuid, uuid, integer, text, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.enforce_shop_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF public.is_shop_primary_owner(OLD.id, auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF ROW(
       NEW.owner_id,
       NEW.plan,
       NEW.plan_status,
       NEW.trial_ends_at,
       NEW.mp_preapproval_id,
       NEW.plan_cycle,
       NEW.plan_expires_at,
       NEW.email,
       NEW.cnpj,
       NEW.legal_name,
       NEW.whatsapp_instance,
       NEW.whatsapp_instance_name,
       NEW.whatsapp_status,
       NEW.active_whatsapp_provider
     ) IS DISTINCT FROM ROW(
       OLD.owner_id,
       OLD.plan,
       OLD.plan_status,
       OLD.trial_ends_at,
       OLD.mp_preapproval_id,
       OLD.plan_cycle,
       OLD.plan_expires_at,
       OLD.email,
       OLD.cnpj,
       OLD.legal_name,
       OLD.whatsapp_instance,
       OLD.whatsapp_instance_name,
       OLD.whatsapp_status,
       OLD.active_whatsapp_provider
     ) THEN
    RAISE EXCEPTION 'forbidden: sensitive shop fields require the primary owner'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_shop_sensitive_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.enforce_shop_sensitive_update()
  FROM anon, authenticated, service_role;

DROP TRIGGER IF EXISTS shops_sensitive_update_guard ON public.shops;
CREATE TRIGGER shops_sensitive_update_guard
BEFORE UPDATE ON public.shops
FOR EACH ROW
EXECUTE FUNCTION private.enforce_shop_sensitive_update();

COMMENT ON TRIGGER shops_sensitive_update_guard ON public.shops IS
  'Allows operational admin updates while reserving owner, billing and credential fields for the primary owner.';

COMMIT;
