
-- 1) Rede de segurança: CHECK constraints (zera valores nulos defensivamente)
UPDATE public.loyalty_accounts SET points = 0 WHERE points < 0;
UPDATE public.loyalty_accounts SET cashback_cents = 0 WHERE cashback_cents < 0;

ALTER TABLE public.loyalty_accounts
  ADD CONSTRAINT loyalty_accounts_points_non_negative CHECK (points >= 0),
  ADD CONSTRAINT loyalty_accounts_cashback_non_negative CHECK (cashback_cents >= 0);

-- 2) RPC atômica: lock + checagem + débito + audit, tudo na mesma transação
CREATE OR REPLACE FUNCTION public.redeem_reward_safe(
  p_shop_id uuid,
  p_client_id uuid,
  p_reward_id uuid,
  p_appointment_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_created_by uuid DEFAULT NULL
)
RETURNS TABLE (
  redemption_id uuid,
  cost_points int,
  cost_cashback_cents int,
  kind text,
  discount_pct numeric,
  service_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reward RECORD;
  v_points int;
  v_cashback int;
  v_redemption_id uuid;
BEGIN
  -- Carrega recompensa
  SELECT id, shop_id, name, cost_points, cost_cashback_cents, kind, discount_pct, service_id, active
    INTO v_reward
  FROM public.loyalty_rewards
  WHERE id = p_reward_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recompensa não encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_reward.active THEN
    RAISE EXCEPTION 'recompensa inativa' USING ERRCODE = 'P0001';
  END IF;
  IF v_reward.shop_id <> p_shop_id THEN
    RAISE EXCEPTION 'recompensa de outro shop' USING ERRCODE = 'P0001';
  END IF;

  -- Garante existência da conta e trava a linha (UPSERT + SELECT FOR UPDATE)
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (p_shop_id, p_client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  SELECT points, cashback_cents INTO v_points, v_cashback
  FROM public.loyalty_accounts
  WHERE shop_id = p_shop_id AND client_id = p_client_id
  FOR UPDATE;

  -- Checagem amigável (rede de segurança final é o CHECK constraint)
  IF v_points < COALESCE(v_reward.cost_points, 0) THEN
    RAISE EXCEPTION 'saldo insuficiente: % pts, necessário %', v_points, v_reward.cost_points
      USING ERRCODE = 'P0001';
  END IF;
  IF v_cashback < COALESCE(v_reward.cost_cashback_cents, 0) THEN
    RAISE EXCEPTION 'cashback insuficiente: % cents, necessário %', v_cashback, v_reward.cost_cashback_cents
      USING ERRCODE = 'P0001';
  END IF;

  -- Insere transação de débito (trigger apply_loyalty_tx atualiza loyalty_accounts;
  -- CHECK constraints rejeitam se o saldo ficar negativo em qualquer race condition)
  INSERT INTO public.loyalty_transactions (
    shop_id, client_id, kind, points_delta, cashback_delta_cents,
    reason, appointment_id, created_by
  ) VALUES (
    p_shop_id, p_client_id, 'redeem',
    -COALESCE(v_reward.cost_points, 0),
    -COALESCE(v_reward.cost_cashback_cents, 0),
    'Resgate: ' || v_reward.name,
    p_appointment_id,
    p_created_by
  );

  -- Audit log
  INSERT INTO public.loyalty_redemptions (
    shop_id, client_id, reward_id, appointment_id,
    points_spent, cashback_spent_cents, applied_value_cents,
    notes, created_by
  ) VALUES (
    p_shop_id, p_client_id, v_reward.id, p_appointment_id,
    COALESCE(v_reward.cost_points, 0),
    COALESCE(v_reward.cost_cashback_cents, 0),
    0,
    p_notes, p_created_by
  )
  RETURNING id INTO v_redemption_id;

  RETURN QUERY SELECT
    v_redemption_id,
    COALESCE(v_reward.cost_points, 0),
    COALESCE(v_reward.cost_cashback_cents, 0),
    v_reward.kind,
    v_reward.discount_pct,
    v_reward.service_id;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) TO authenticated, service_role;
