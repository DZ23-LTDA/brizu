
-- Revoke broad PUBLIC execute on all SECURITY DEFINER helpers, then grant minimally.
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;

-- Helpers used inside RLS policies need to be callable in those policy contexts:
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_shop_member(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_shop_owner(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) TO authenticated;
-- handle_new_user, update_updated_at_column: triggers only, no role needs EXECUTE
