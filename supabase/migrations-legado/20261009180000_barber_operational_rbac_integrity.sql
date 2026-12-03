-- Align operational RLS with the role matrix rendered by the Barber app.
-- Membership alone includes professionals, who must not be able to mutate
-- catalog, marketing, feedback or administrative configuration through REST.

BEGIN;

CREATE OR REPLACE FUNCTION public.is_shop_manager(_shop_id uuid, _user_id uuid)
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
  AND (
    EXISTS (
      SELECT 1 FROM public.shops shop
       WHERE shop.id = _shop_id
         AND shop.owner_id = _user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.shop_members member
       WHERE member.shop_id = _shop_id
         AND member.user_id = _user_id
         AND member.role IN ('owner', 'admin', 'manager')
    )
    OR EXISTS (
      SELECT 1 FROM public.user_roles account_role
       WHERE account_role.user_id = _user_id
         AND account_role.role = 'super_admin'::public.app_role
    )
  );
$function$;

REVOKE ALL ON FUNCTION public.is_shop_manager(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_shop_manager(uuid, uuid)
  TO authenticated, service_role;

-- The existing customer-review policy calls this caller-bound predicate.
-- Without EXECUTE, PostgreSQL raises 42501 while evaluating the policy even
-- for a manager reply. It exposes only whether the current user has a
-- completed appointment in the requested shop.
ALTER FUNCTION public.caller_was_served_by_shop(uuid)
  SET search_path = pg_catalog, public, pg_temp;
REVOKE ALL ON FUNCTION public.caller_was_served_by_shop(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caller_was_served_by_shop(uuid)
  TO authenticated, service_role;

-- RLS is evaluated only after PostgreSQL table privileges. The shared schema
-- was hardened to remove broad browser grants, so every browser-facing table
-- below receives only the operations exposed by this product. Policies still
-- decide which shop and which role may touch each row.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.barber_waiting_list,
  public.client_groups,
  public.appointment_reminders,
  public.business_hours,
  public.service_categories,
  public.service_packages,
  public.shop_news,
  public.coupons,
  public.subscription_plans,
  public.suppliers,
  public.equipment
TO authenticated;
GRANT SELECT ON TABLE public.nps_responses TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.shop_reviews TO authenticated;

-- Reception operates the waiting list. Configuration remains manager-only.
DROP POLICY IF EXISTS "dz23_write_gate" ON public.barber_waiting_list;
DROP POLICY IF EXISTS "members read waiting" ON public.barber_waiting_list;
DROP POLICY IF EXISTS "staff read waiting" ON public.barber_waiting_list;
CREATE POLICY "staff read waiting" ON public.barber_waiting_list
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()));

DROP POLICY IF EXISTS "members write waiting" ON public.barber_waiting_list;
DROP POLICY IF EXISTS "staff write waiting" ON public.barber_waiting_list;
CREATE POLICY "staff write waiting" ON public.barber_waiting_list
  FOR ALL TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.client_groups;
DROP POLICY IF EXISTS "client_groups shop members" ON public.client_groups;
DROP POLICY IF EXISTS "client_groups staff read" ON public.client_groups;
CREATE POLICY "client_groups staff read" ON public.client_groups
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()));
DROP POLICY IF EXISTS "client_groups managers manage" ON public.client_groups;
CREATE POLICY "client_groups managers manage" ON public.client_groups
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.appointment_reminders;
DROP POLICY IF EXISTS "members manage reminders" ON public.appointment_reminders;
DROP POLICY IF EXISTS "managers manage reminders" ON public.appointment_reminders;
CREATE POLICY "managers manage reminders" ON public.appointment_reminders
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "business_hours shop members write" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours shop members update" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours shop members delete" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours managers insert" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours managers update" ON public.business_hours;
DROP POLICY IF EXISTS "business_hours managers delete" ON public.business_hours;
CREATE POLICY "business_hours managers insert" ON public.business_hours
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "business_hours managers update" ON public.business_hours
  FOR UPDATE TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "business_hours managers delete" ON public.business_hours
  FOR DELETE TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

-- Administrative catalog and marketing configuration starts at manager.
DROP POLICY IF EXISTS "dz23_write_gate" ON public.service_categories;
DROP POLICY IF EXISTS "members manage categories" ON public.service_categories;
DROP POLICY IF EXISTS "managers manage categories" ON public.service_categories;
CREATE POLICY "managers manage categories" ON public.service_categories
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.service_packages;
DROP POLICY IF EXISTS "members manage packages" ON public.service_packages;
DROP POLICY IF EXISTS "managers manage packages" ON public.service_packages;
CREATE POLICY "managers manage packages" ON public.service_packages
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.shop_news;
DROP POLICY IF EXISTS "members manage news" ON public.shop_news;
DROP POLICY IF EXISTS "managers manage news" ON public.shop_news;
CREATE POLICY "managers manage news" ON public.shop_news
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.coupons;
DROP POLICY IF EXISTS "members manage coupons" ON public.coupons;
DROP POLICY IF EXISTS "managers manage coupons" ON public.coupons;
CREATE POLICY "managers manage coupons" ON public.coupons
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "members manage sub_plans" ON public.subscription_plans;
DROP POLICY IF EXISTS "managers manage sub_plans" ON public.subscription_plans;
CREATE POLICY "managers manage sub_plans" ON public.subscription_plans
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.suppliers;
DROP POLICY IF EXISTS "suppliers shop members" ON public.suppliers;
DROP POLICY IF EXISTS "suppliers managers manage" ON public.suppliers;
CREATE POLICY "suppliers managers manage" ON public.suppliers
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

DROP POLICY IF EXISTS "dz23_write_gate" ON public.equipment;
DROP POLICY IF EXISTS "equipment shop members" ON public.equipment;
DROP POLICY IF EXISTS "equipment managers manage" ON public.equipment;
CREATE POLICY "equipment managers manage" ON public.equipment
  FOR ALL TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

-- NPS is evidence supplied by clients/integrations, not an admin CRUD. Until
-- there is a customer submission endpoint, authenticated operators only read.
DROP POLICY IF EXISTS "dz23_write_gate" ON public.nps_responses;
DROP POLICY IF EXISTS "members manage nps" ON public.nps_responses;
DROP POLICY IF EXISTS "managers read nps" ON public.nps_responses;
CREATE POLICY "managers read nps" ON public.nps_responses
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));
REVOKE INSERT, UPDATE, DELETE ON TABLE public.nps_responses FROM authenticated;

-- Only managers may publish an owner reply. A trigger restricts the columns
-- because permissive UPDATE policies otherwise allow changing the rating too.
DROP POLICY IF EXISTS "Shop members can reply to reviews" ON public.shop_reviews;
DROP POLICY IF EXISTS "Shop managers can reply to reviews" ON public.shop_reviews;
CREATE POLICY "Shop managers can reply to reviews" ON public.shop_reviews
  FOR UPDATE TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()));

CREATE OR REPLACE FUNCTION private.enforce_shop_review_update_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'review_identity_is_immutable' USING ERRCODE = '42501';
  END IF;

  IF public.is_shop_manager(OLD.shop_id, caller) THEN
    IF ROW(NEW.author_name, NEW.rating, NEW.comment,
           NEW.customer_reply, NEW.customer_replied_at)
       IS DISTINCT FROM
       ROW(OLD.author_name, OLD.rating, OLD.comment,
           OLD.customer_reply, OLD.customer_replied_at) THEN
      RAISE EXCEPTION 'manager_may_only_change_owner_reply' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF caller IS NOT NULL AND caller = OLD.user_id THEN
    IF ROW(NEW.owner_reply, NEW.owner_replied_at)
       IS DISTINCT FROM ROW(OLD.owner_reply, OLD.owner_replied_at) THEN
      RAISE EXCEPTION 'reviewer_may_not_change_owner_reply' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'review_update_forbidden' USING ERRCODE = '42501';
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_shop_review_update_fields()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS shop_reviews_00_update_guard ON public.shop_reviews;
CREATE TRIGGER shop_reviews_00_update_guard
BEFORE UPDATE ON public.shop_reviews
FOR EACH ROW EXECUTE FUNCTION private.enforce_shop_review_update_fields();

DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'appointment_reminders_offset_range'
       AND conrelid = 'public.appointment_reminders'::regclass
  ) THEN
    ALTER TABLE public.appointment_reminders
      ADD CONSTRAINT appointment_reminders_offset_range
      CHECK (offset_minutes BETWEEN 15 AND 10080) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'appointment_reminders_template_length'
       AND conrelid = 'public.appointment_reminders'::regclass
  ) THEN
    ALTER TABLE public.appointment_reminders
      ADD CONSTRAINT appointment_reminders_template_length
      CHECK (length(trim(template)) BETWEEN 1 AND 1000) NOT VALID;
  END IF;
END;
$constraints$;

COMMIT;
