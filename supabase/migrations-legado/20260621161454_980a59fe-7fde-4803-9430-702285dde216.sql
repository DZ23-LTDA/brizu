
-- =========================================================
-- SECURITY LOCKDOWN — Phase 1+2
-- =========================================================

-- ---------- FASE 1: Policies TO public em ações de escrita ----------
-- shop_photos: "Members manage shop photos" (ALL TO public) -> authenticated
DROP POLICY IF EXISTS "Members manage shop photos" ON public.shop_photos;
CREATE POLICY "Members manage shop photos"
  ON public.shop_photos
  AS PERMISSIVE
  FOR ALL
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- shop_reviews: "Shop members can reply to reviews" (UPDATE TO public) -> authenticated
DROP POLICY IF EXISTS "Shop members can reply to reviews" ON public.shop_reviews;
CREATE POLICY "Shop members can reply to reviews"
  ON public.shop_reviews
  AS PERMISSIVE
  FOR UPDATE
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- ---------- FASE 2: SECURITY DEFINER lockdown ----------
-- Trigger-only functions: revoke from anon/authenticated/public (triggers run as table owner)
REVOKE EXECUTE ON FUNCTION public.apply_loyalty_tx()           FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_stock_movement()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.bump_wa_conversation()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.deactivate_prev_overrides()  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.on_appointment_completed()   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.on_comanda_closed()          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recalc_client_reliability()  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recalc_comanda_total()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_checkin_token()          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column()   FROM PUBLIC, anon, authenticated;

-- App-facing helpers: revoke from anon (sensitive), keep authenticated + service_role
REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_effective_plan(uuid)        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_primary_role(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_active_plan(uuid, text)     FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) FROM PUBLIC, anon;

-- Garantir grants explícitos para authenticated/service_role
GRANT EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_effective_plan(uuid)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_primary_role(uuid)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_plan(uuid, text)     TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) TO authenticated, service_role;
