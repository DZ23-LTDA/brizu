-- Defense-in-depth: revoke column-level UPDATE on sensitive financial/statistical
-- fields in public.clients from authenticated. The clients_self_update_guard trigger
-- already resets these for non-shop-members, but column-level REVOKE prevents the
-- Data API from even attempting the write, returning a clear permission error.
-- Service role and SECURITY DEFINER functions are not affected.
REVOKE UPDATE (
  loyalty_points,
  cashback_balance,
  reliability_score,
  total_no_shows,
  total_completed,
  total_canceled,
  stripe_customer_id,
  default_payment_method_id,
  shop_id,
  user_id,
  auth_user_id,
  preferred_professional_id
) ON public.clients FROM authenticated;

-- Re-affirm safe self-update columns (no-op if already granted by table GRANT, but
-- explicit for clarity in audits).
GRANT UPDATE (name, phone, email, birthday, notes) ON public.clients TO authenticated;
