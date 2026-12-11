-- =============================================================================
-- Fidelidade: o resgate confere o NÍVEL da ficha antes de debitar.
--
-- redeem_reward_safe (schema inicial) validava loja, cliente, recompensa,
-- serviço, agendamento e saldo, mas NÃO conferia loyalty_rewards.min_tier
-- contra loyalty_accounts.tier: um resgate por chamada direta levava uma
-- recompensa acima do nível do cliente.
--
-- Agora, depois de travar a ficha da loja da recompensa (FOR UPDATE) e antes
-- de qualquer débito, o nível da ficha tem de ser >= min_tier na hierarquia do
-- CHECK (bronze < silver < gold < vip). Nível fora da hierarquia recusa
-- (falha fechada). O débito continua só na ficha (shop_id, client_id) da loja
-- da recompensa (a recompensa de outra loja e o cliente de outra loja já eram
-- recusados antes).
-- E CONSUMO ÚNICO por agendamento: a mesma recompensa já resgatada no mesmo
-- agendamento devolve o resgate existente (sem debitar nem reaplicar) — um
-- retry ou duplo envio transformava R$ 90 em R$ 81 e debitava de novo.
-- (Resgate SEM agendamento ainda não tem chave de idempotência: registrado.)
-- E CHAVE DE IDEMPOTÊNCIA (resgate com ou sem agendamento): p_idempotency_key,
-- gerada pelo cliente por intenção de resgate, gravada no resgate com
-- unicidade por (loja, cliente, chave). A mesma chave devolve o resgate
-- existente (sem debitar nem reaplicar); a mesma chave para OUTRO resgate
-- (outra recompensa/agendamento) é recusada. Sob trava consultiva da chave.
-- Compatibilidade: sem chave (quem ainda não manda), o resgate segue como
-- antes; com agendamento, o consumo único acima vale do mesmo jeito.
-- Assinatura: ganha p_idempotency_key DEFAULT NULL. A de 6 parâmetros sai
-- (DROP) para não haver sobrecarga ambígua no PostgREST; chamadas sem a chave
-- continuam válidas pelo DEFAULT. Retorno, SECURITY DEFINER, search_path e
-- permissões (só service_role): os mesmos.
-- =============================================================================

ALTER TABLE public.loyalty_redemptions ADD COLUMN IF NOT EXISTS idempotency_key text;

-- o limite de tamanho existe mesmo se a coluna já existia (reaplicação parcial)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.loyalty_redemptions'::regclass
       AND conname = 'loyalty_redemptions_idempotency_key_tamanho'
  ) THEN
    ALTER TABLE public.loyalty_redemptions
      ADD CONSTRAINT loyalty_redemptions_idempotency_key_tamanho
      CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 200);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_redemptions_idempotency_key_uniq
  ON public.loyalty_redemptions (shop_id, client_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP FUNCTION IF EXISTS public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid);


CREATE OR REPLACE FUNCTION public.redeem_reward_safe(p_shop_id uuid, p_client_id uuid, p_reward_id uuid, p_appointment_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text) RETURNS TABLE(o_redemption_id uuid, o_cost_points integer, o_cost_cashback_cents integer, o_kind text, o_discount_pct numeric, o_service_id uuid, o_applied_value_cents integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_reward public.loyalty_rewards%ROWTYPE;
  v_points integer;
  v_cashback integer;
  v_redemption_id uuid;
  v_tx_kind text;
  v_appointment public.appointments%ROWTYPE;
  v_applied_value_cents integer := 0;
  v_tier text;
  v_existente public.loyalty_redemptions%ROWTYPE;
  -- hierarquia do CHECK de loyalty_accounts.tier / loyalty_rewards.min_tier
  v_niveis constant text[] := ARRAY['bronze', 'silver', 'gold', 'vip'];
BEGIN
  IF p_created_by IS NOT NULL
     AND NOT public.is_shop_manager(p_shop_id, p_created_by) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = p_client_id AND c.shop_id = p_shop_id
  ) THEN
    RAISE EXCEPTION 'client does not belong to shop' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_reward
  FROM public.loyalty_rewards r
  WHERE r.id = p_reward_id
  FOR SHARE;

  IF v_reward.id IS NULL THEN
    RAISE EXCEPTION 'recompensa não encontrada' USING ERRCODE = 'P0002';
  END IF;

  -- CHAVE DE IDEMPOTÊNCIA: a mesma intenção de resgate (retry após resposta
  -- perdida, duplo envio) devolve o resgate já feito com ela
  IF p_idempotency_key IS NOT NULL THEN
    IF length(p_idempotency_key) NOT BETWEEN 8 AND 200 THEN
      RAISE EXCEPTION 'chave de idempotência inválida' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'resgate:' || p_shop_id::text || ':' || p_client_id::text || ':' || p_idempotency_key, 0));
    SELECT * INTO v_existente
      FROM public.loyalty_redemptions lr
     WHERE lr.shop_id = p_shop_id
       AND lr.client_id = p_client_id
       AND lr.idempotency_key = p_idempotency_key;
    IF v_existente.id IS NOT NULL THEN
      IF v_existente.reward_id IS DISTINCT FROM v_reward.id
         OR v_existente.appointment_id IS DISTINCT FROM p_appointment_id THEN
        RAISE EXCEPTION 'chave de idempotência já usada em outro resgate' USING ERRCODE = 'P0001';
      END IF;
      o_redemption_id := v_existente.id;
      o_cost_points := v_existente.points_spent;
      o_cost_cashback_cents := v_existente.cashback_spent_cents;
      o_kind := v_reward.kind;
      o_discount_pct := v_reward.discount_pct;
      o_service_id := v_reward.service_id;
      o_applied_value_cents := v_existente.applied_value_cents;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;
  IF NOT v_reward.active THEN
    RAISE EXCEPTION 'recompensa inativa' USING ERRCODE = 'P0001';
  END IF;
  IF v_reward.shop_id <> p_shop_id THEN
    RAISE EXCEPTION 'recompensa de outro shop' USING ERRCODE = 'P0001';
  END IF;

  IF v_reward.kind = 'service' AND (
    v_reward.service_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.services s
      WHERE s.id = v_reward.service_id
        AND s.shop_id = p_shop_id
        AND s.active
    )
  ) THEN
    RAISE EXCEPTION 'serviço da recompensa indisponível' USING ERRCODE = '23514';
  END IF;

  IF p_appointment_id IS NOT NULL THEN
    SELECT * INTO v_appointment
    FROM public.appointments a
    WHERE a.id = p_appointment_id
    FOR UPDATE;

    IF v_appointment.id IS NULL
       OR v_appointment.shop_id <> p_shop_id
       OR v_appointment.client_id IS DISTINCT FROM p_client_id THEN
      RAISE EXCEPTION 'appointment does not match shop and client' USING ERRCODE = '23514';
    END IF;

    -- CONSUMO ÚNICO por agendamento: a mesma recompensa já resgatada neste
    -- agendamento (retry após resposta perdida, duplo envio) devolve o resgate
    -- existente, sem debitar de novo nem reaplicar o benefício. A trava do
    -- agendamento (FOR UPDATE acima) serializa chamadas concorrentes: a
    -- segunda espera o commit da primeira e esta consulta já a enxerga.
    SELECT * INTO v_existente
      FROM public.loyalty_redemptions lr
     WHERE lr.shop_id = p_shop_id
       AND lr.client_id = p_client_id
       AND lr.appointment_id = p_appointment_id
       AND lr.reward_id = v_reward.id
     ORDER BY lr.created_at, lr.id
     LIMIT 1;
    IF v_existente.id IS NOT NULL THEN
      -- a chave desta intenção passa a apontar para o resgate devolvido (o
      -- reuso dela noutro resgate é recusado, como no caminho da chave)
      IF p_idempotency_key IS NOT NULL AND v_existente.idempotency_key IS NULL THEN
        UPDATE public.loyalty_redemptions SET idempotency_key = p_idempotency_key
         WHERE id = v_existente.id;
      END IF;
      o_redemption_id := v_existente.id;
      o_cost_points := v_existente.points_spent;
      o_cost_cashback_cents := v_existente.cashback_spent_cents;
      o_kind := v_reward.kind;
      o_discount_pct := v_reward.discount_pct;
      o_service_id := v_reward.service_id;
      o_applied_value_cents := v_existente.applied_value_cents;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (p_shop_id, p_client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  -- a ficha DESTA loja (a da recompensa: v_reward.shop_id = p_shop_id acima)
  SELECT a.points, a.cashback_cents, a.tier INTO v_points, v_cashback, v_tier
  FROM public.loyalty_accounts a
  WHERE a.shop_id = p_shop_id AND a.client_id = p_client_id
  FOR UPDATE;

  -- NÍVEL: a recompensa exige min_tier; a ficha precisa estar nesse nível ou
  -- acima (bronze < silver < gold < vip). Nível fora da hierarquia (ou nulo)
  -- recusa: falha fechada, antes de qualquer débito.
  IF array_position(v_niveis, v_tier) IS NULL
     OR array_position(v_niveis, coalesce(v_reward.min_tier, 'bronze')) IS NULL
     OR array_position(v_niveis, v_tier)
        < array_position(v_niveis, coalesce(v_reward.min_tier, 'bronze')) THEN
    RAISE EXCEPTION 'nível insuficiente: %, necessário %',
      coalesce(v_tier, 'sem nível'), coalesce(v_reward.min_tier, 'bronze')
      USING ERRCODE = 'P0001';
  END IF;

  IF v_points < COALESCE(v_reward.cost_points, 0) THEN
    RAISE EXCEPTION 'saldo insuficiente: % pts, necessário %',
      v_points, v_reward.cost_points USING ERRCODE = 'P0001';
  END IF;
  IF v_cashback < COALESCE(v_reward.cost_cashback_cents, 0) THEN
    RAISE EXCEPTION 'cashback insuficiente: % cents, necessário %',
      v_cashback, v_reward.cost_cashback_cents USING ERRCODE = 'P0001';
  END IF;

  IF p_appointment_id IS NOT NULL AND v_reward.kind = 'discount' THEN
    IF v_reward.discount_pct IS NULL
       OR v_reward.discount_pct <= 0
       OR v_reward.discount_pct > 100 THEN
      RAISE EXCEPTION 'percentual de desconto inválido' USING ERRCODE = '23514';
    END IF;
    v_applied_value_cents := round(
      v_appointment.price * v_reward.discount_pct / 100 * 100
    )::integer;
    UPDATE public.appointments
    SET price = round(v_appointment.price * (1 - v_reward.discount_pct / 100), 2)
    WHERE id = p_appointment_id;
  ELSIF p_appointment_id IS NOT NULL AND v_reward.kind = 'service' THEN
    v_applied_value_cents := round(v_appointment.price * 100)::integer;
    UPDATE public.appointments
    SET service_id = v_reward.service_id, price = 0
    WHERE id = p_appointment_id;
  ELSIF v_reward.kind = 'cashback' THEN
    v_applied_value_cents := COALESCE(v_reward.cost_cashback_cents, 0);
  END IF;

  v_tx_kind := CASE
    WHEN COALESCE(v_reward.cost_cashback_cents, 0) > 0
         AND COALESCE(v_reward.cost_points, 0) = 0 THEN 'redeem_cashback'
    ELSE 'redeem_points'
  END;

  INSERT INTO public.loyalty_transactions (
    shop_id, client_id, kind, points_delta, cashback_delta_cents,
    reason, appointment_id, created_by
  ) VALUES (
    p_shop_id, p_client_id, v_tx_kind,
    -COALESCE(v_reward.cost_points, 0),
    -COALESCE(v_reward.cost_cashback_cents, 0),
    'Resgate: ' || v_reward.name,
    p_appointment_id, p_created_by
  );

  INSERT INTO public.loyalty_redemptions (
    shop_id, client_id, reward_id, appointment_id,
    points_spent, cashback_spent_cents, applied_value_cents,
    notes, created_by, idempotency_key
  ) VALUES (
    p_shop_id, p_client_id, v_reward.id, p_appointment_id,
    COALESCE(v_reward.cost_points, 0),
    COALESCE(v_reward.cost_cashback_cents, 0),
    v_applied_value_cents,
    p_notes, p_created_by, p_idempotency_key
  ) RETURNING id INTO v_redemption_id;

  o_redemption_id := v_redemption_id;
  o_cost_points := COALESCE(v_reward.cost_points, 0);
  o_cost_cashback_cents := COALESCE(v_reward.cost_cashback_cents, 0);
  o_kind := v_reward.kind;
  o_discount_pct := v_reward.discount_pct;
  o_service_id := v_reward.service_id;
  o_applied_value_cents := v_applied_value_cents;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid, text) IS
  'Atomically validates tenant ownership, loyalty tier (min_tier), spends loyalty balance, applies an appointment benefit, and records the redemption.';

REVOKE ALL ON FUNCTION public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid, text) TO service_role;
