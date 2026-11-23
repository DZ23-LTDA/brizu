ALTER TABLE public.shops ALTER COLUMN ai_auto_reply_enabled SET DEFAULT true;

UPDATE public.shops
SET ai_auto_reply_enabled = true
WHERE ai_auto_reply_enabled = false
  AND whatsapp_status IS NOT NULL
  AND name NOT ILIKE '%QA%'
  AND name NOT ILIKE '%teste%'
  AND name NOT ILIKE '%FASE%';

DO $$
DECLARE
  s RECORD;
  day_keys TEXT[] := ARRAY['sun','mon','tue','wed','thu','fri','sat'];
  k TEXT;
  idx INT;
  d JSONB;
  v_open TEXT;
  v_close TEXT;
  v_closed BOOLEAN;
BEGIN
  FOR s IN SELECT id, business_hours FROM public.shops WHERE business_hours IS NOT NULL LOOP
    DELETE FROM public.business_hours WHERE shop_id = s.id;
    FOR idx IN 0..6 LOOP
      k := day_keys[idx + 1];
      d := s.business_hours -> k;
      IF d IS NULL THEN CONTINUE; END IF;
      v_open := NULLIF(d ->> 'open','');
      v_close := NULLIF(d ->> 'close','');
      v_closed := COALESCE((d ->> 'closed')::boolean, false) OR v_open IS NULL OR v_close IS NULL;
      INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, break_start, break_end, closed)
      VALUES (
        s.id,
        idx,
        CASE WHEN v_closed THEN NULL ELSE v_open::time END,
        CASE WHEN v_closed THEN NULL ELSE v_close::time END,
        NULL, NULL,
        v_closed
      );
    END LOOP;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.seed_default_business_hours(_shop_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES
    (_shop_id, 0, '09:00', '13:00', true),
    (_shop_id, 1, '09:00', '19:00', false),
    (_shop_id, 2, '09:00', '19:00', false),
    (_shop_id, 3, '09:00', '19:00', false),
    (_shop_id, 4, '09:00', '19:00', false),
    (_shop_id, 5, '09:00', '19:00', false),
    (_shop_id, 6, '09:00', '18:00', false)
  ON CONFLICT DO NOTHING;
END;
$$;

GRANT EXECUTE ON FUNCTION public.seed_default_business_hours(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _shop_id UUID; _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  INSERT INTO public.shops (owner_id, name, slug, phone)
  VALUES (_uid, _name, _slug, _phone) RETURNING id INTO _shop_id;

  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _uid, 'owner');

  INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id);

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  PERFORM public.seed_default_business_hours(_shop_id);

  RETURN _shop_id;
END;
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT s.id FROM public.shops s
    LEFT JOIN public.business_hours bh ON bh.shop_id = s.id
    WHERE bh.shop_id IS NULL
    GROUP BY s.id
  LOOP
    PERFORM public.seed_default_business_hours(r.id);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.get_my_shop_id()
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT s.id
  FROM public.shops s
  WHERE s.owner_id = auth.uid()
     OR EXISTS (
       SELECT 1 FROM public.shop_members m
       WHERE m.shop_id = s.id
         AND m.user_id = auth.uid()
         AND m.role IN ('owner','admin')
     )
  ORDER BY s.created_at ASC
  LIMIT 1
$$;

GRANT EXECUTE ON FUNCTION public.get_my_shop_id() TO authenticated;

ALTER TABLE public.mp_subscriptions
  ADD COLUMN IF NOT EXISTS payment_method TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mp_payments_renewal_ref
  ON public.mp_payments (external_reference)
  WHERE external_reference LIKE 'renewal_%' AND status IN ('approved','pending','in_process','authorized');

CREATE INDEX IF NOT EXISTS idx_mp_subs_pix_next_payment
  ON public.mp_subscriptions (next_payment_date)
  WHERE payment_method = 'pix' AND status = 'authorized';

DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;

REVOKE SELECT ON public.shops FROM anon;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT column_name
    FROM information_schema.column_privileges
    WHERE table_schema='public' AND table_name='shops'
      AND grantee='anon' AND privilege_type='SELECT'
  LOOP
    EXECUTE format('REVOKE SELECT (%I) ON public.shops FROM anon', r.column_name);
  END LOOP;
END$$;

ALTER VIEW public.marketplace_shops SET (security_invoker = off);
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;

UPDATE public.loyalty_accounts SET points = 0 WHERE points < 0;
UPDATE public.loyalty_accounts SET cashback_cents = 0 WHERE cashback_cents < 0;

DO $$
BEGIN
  BEGIN
    ALTER TABLE public.loyalty_accounts
      ADD CONSTRAINT loyalty_accounts_points_non_negative CHECK (points >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN
    ALTER TABLE public.loyalty_accounts
      ADD CONSTRAINT loyalty_accounts_cashback_non_negative CHECK (cashback_cents >= 0);
  EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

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

  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (p_shop_id, p_client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  SELECT points, cashback_cents INTO v_points, v_cashback
  FROM public.loyalty_accounts
  WHERE shop_id = p_shop_id AND client_id = p_client_id
  FOR UPDATE;

  IF v_points < COALESCE(v_reward.cost_points, 0) THEN
    RAISE EXCEPTION 'saldo insuficiente: % pts, necessário %', v_points, v_reward.cost_points
      USING ERRCODE = 'P0001';
  END IF;
  IF v_cashback < COALESCE(v_reward.cost_cashback_cents, 0) THEN
    RAISE EXCEPTION 'cashback insuficiente: % cents, necessário %', v_cashback, v_reward.cost_cashback_cents
      USING ERRCODE = 'P0001';
  END IF;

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