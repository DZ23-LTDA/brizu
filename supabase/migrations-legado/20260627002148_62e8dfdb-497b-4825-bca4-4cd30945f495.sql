
DROP FUNCTION IF EXISTS public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid);

CREATE OR REPLACE FUNCTION public.redeem_reward_safe(
  p_shop_id uuid,
  p_client_id uuid,
  p_reward_id uuid,
  p_appointment_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_created_by uuid DEFAULT NULL
)
RETURNS TABLE (
  o_redemption_id uuid,
  o_cost_points int,
  o_cost_cashback_cents int,
  o_kind text,
  o_discount_pct numeric,
  o_service_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reward_id uuid;
  v_reward_shop uuid;
  v_reward_name text;
  v_cost_points int;
  v_cost_cashback int;
  v_kind text;
  v_discount_pct numeric;
  v_service_id uuid;
  v_active boolean;
  v_points int;
  v_cashback int;
  v_redemption_id uuid;
BEGIN
  SELECT lr.id, lr.shop_id, lr.name, lr.cost_points, lr.cost_cashback_cents,
         lr.kind, lr.discount_pct, lr.service_id, lr.active
    INTO v_reward_id, v_reward_shop, v_reward_name, v_cost_points, v_cost_cashback,
         v_kind, v_discount_pct, v_service_id, v_active
  FROM public.loyalty_rewards lr
  WHERE lr.id = p_reward_id;

  IF v_reward_id IS NULL THEN
    RAISE EXCEPTION 'recompensa não encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_active THEN
    RAISE EXCEPTION 'recompensa inativa' USING ERRCODE = 'P0001';
  END IF;
  IF v_reward_shop <> p_shop_id THEN
    RAISE EXCEPTION 'recompensa de outro shop' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (p_shop_id, p_client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  SELECT la.points, la.cashback_cents INTO v_points, v_cashback
  FROM public.loyalty_accounts la
  WHERE la.shop_id = p_shop_id AND la.client_id = p_client_id
  FOR UPDATE;

  IF v_points < COALESCE(v_cost_points, 0) THEN
    RAISE EXCEPTION 'saldo insuficiente: % pts, necessário %', v_points, v_cost_points
      USING ERRCODE = 'P0001';
  END IF;
  IF v_cashback < COALESCE(v_cost_cashback, 0) THEN
    RAISE EXCEPTION 'cashback insuficiente: % cents, necessário %', v_cashback, v_cost_cashback
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.loyalty_transactions (
    shop_id, client_id, kind, points_delta, cashback_delta_cents,
    reason, appointment_id, created_by
  ) VALUES (
    p_shop_id, p_client_id, 'redeem',
    -COALESCE(v_cost_points, 0),
    -COALESCE(v_cost_cashback, 0),
    'Resgate: ' || v_reward_name,
    p_appointment_id,
    p_created_by
  );

  INSERT INTO public.loyalty_redemptions (
    shop_id, client_id, reward_id, appointment_id,
    points_spent, cashback_spent_cents, applied_value_cents,
    notes, created_by
  ) VALUES (
    p_shop_id, p_client_id, v_reward_id, p_appointment_id,
    COALESCE(v_cost_points, 0), COALESCE(v_cost_cashback, 0), 0,
    p_notes, p_created_by
  )
  RETURNING id INTO v_redemption_id;

  o_redemption_id := v_redemption_id;
  o_cost_points := COALESCE(v_cost_points, 0);
  o_cost_cashback_cents := COALESCE(v_cost_cashback, 0);
  o_kind := v_kind;
  o_discount_pct := v_discount_pct;
  o_service_id := v_service_id;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) TO authenticated, service_role;
