BEGIN;

-- The WhatsApp screen is owner-only in both verticals. The original ALL
-- policies allowed every shop member (including reception/professional) to
-- create, rewrite or delete templates and automatic replies. Keep member read
-- access for operational rendering, but align every browser write with the
-- owner/super-admin boundary used by the application.

ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_auto_replies ENABLE ROW LEVEL SECURITY;

-- `dz23_can_write` deliberately authorizes only a tenant member/owner (or a
-- service role) before it evaluates plan state. Platform super-admins are not
-- tenant members, so the previous restrictive gate silently overruled the
-- explicit super-admin manage policy below. Preserve plan enforcement for
-- tenants and add the same platform role exception used by the route boundary.
DROP POLICY IF EXISTS dz23_write_gate ON public.whatsapp_templates;
DROP POLICY IF EXISTS dz23_write_gate_insert ON public.whatsapp_templates;
DROP POLICY IF EXISTS dz23_write_gate_update ON public.whatsapp_templates;
DROP POLICY IF EXISTS dz23_write_gate_delete ON public.whatsapp_templates;

CREATE POLICY dz23_write_gate_insert
  ON public.whatsapp_templates
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY dz23_write_gate_update
  ON public.whatsapp_templates
  AS RESTRICTIVE
  FOR UPDATE TO authenticated
  USING (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  )
  WITH CHECK (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY dz23_write_gate_delete
  ON public.whatsapp_templates
  AS RESTRICTIVE
  FOR DELETE TO authenticated
  USING (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

DROP POLICY IF EXISTS wa_tpl_members_all ON public.whatsapp_templates;
DROP POLICY IF EXISTS "whatsapp templates members read" ON public.whatsapp_templates;
DROP POLICY IF EXISTS "whatsapp templates owner manage" ON public.whatsapp_templates;

CREATE POLICY "whatsapp templates members read"
  ON public.whatsapp_templates
  FOR SELECT TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY "whatsapp templates owner manage"
  ON public.whatsapp_templates
  FOR ALL TO authenticated
  USING (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  )
  WITH CHECK (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

DROP POLICY IF EXISTS wa_ar_members_all ON public.whatsapp_auto_replies;
DROP POLICY IF EXISTS dz23_write_gate ON public.whatsapp_auto_replies;
DROP POLICY IF EXISTS dz23_write_gate_insert ON public.whatsapp_auto_replies;
DROP POLICY IF EXISTS dz23_write_gate_update ON public.whatsapp_auto_replies;
DROP POLICY IF EXISTS dz23_write_gate_delete ON public.whatsapp_auto_replies;

CREATE POLICY dz23_write_gate_insert
  ON public.whatsapp_auto_replies
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY dz23_write_gate_update
  ON public.whatsapp_auto_replies
  AS RESTRICTIVE
  FOR UPDATE TO authenticated
  USING (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  )
  WITH CHECK (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY dz23_write_gate_delete
  ON public.whatsapp_auto_replies
  AS RESTRICTIVE
  FOR DELETE TO authenticated
  USING (
    public.dz23_can_write(shop_id)
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

DROP POLICY IF EXISTS "whatsapp auto replies members read" ON public.whatsapp_auto_replies;
DROP POLICY IF EXISTS "whatsapp auto replies owner manage" ON public.whatsapp_auto_replies;

CREATE POLICY "whatsapp auto replies members read"
  ON public.whatsapp_auto_replies
  FOR SELECT TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE POLICY "whatsapp auto replies owner manage"
  ON public.whatsapp_auto_replies
  FOR ALL TO authenticated
  USING (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  )
  WITH CHECK (
    public.is_shop_primary_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

-- The shared cloud access baseline intentionally revoked browser privileges
-- from tables it did not enumerate. These grants make the existing direct
-- Supabase UI calls operational; RLS remains the authority for tenant/role.
REVOKE ALL ON TABLE public.whatsapp_templates, public.whatsapp_auto_replies
  FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.whatsapp_templates, public.whatsapp_auto_replies
  TO authenticated;

-- The command-specific dz23_write_gate policies remain RESTRICTIVE: an
-- ordinary tenant needs an allowed plan state for INSERT, UPDATE and DELETE,
-- while SELECT remains available in read-only mode. Platform super-admins use
-- the explicit, audited role exception from the application boundary.

COMMIT;
