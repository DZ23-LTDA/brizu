
-- BLOCO 01: referrals
DROP POLICY IF EXISTS "referrals: public lookup by code" ON public.referrals;

CREATE OR REPLACE FUNCTION public.lookup_referral_code(p_code text)
RETURNS TABLE(code text, status text, reward_points integer, reward_cashback_cents integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.code, r.status, r.reward_points, r.reward_cashback_cents
  FROM public.referrals r
  WHERE r.code = p_code
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_referral_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lookup_referral_code(text) TO anon, authenticated;

-- BLOCO 02: cash_movements — restringir a authenticated
DROP POLICY IF EXISTS "shop members manage cash movements" ON public.cash_movements;
CREATE POLICY "shop members manage cash movements"
  ON public.cash_movements
  FOR ALL
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
