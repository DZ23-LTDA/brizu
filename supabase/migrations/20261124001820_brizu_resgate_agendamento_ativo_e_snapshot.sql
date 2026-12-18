-- =============================================================================
-- Fidelidade: o resgate com agendamento só vale em agendamento ATIVO e, no
-- brinde, do MESMO serviço; o replay devolve os termos da época.
--
-- Decisões do orquestrador (2026-12-02), três regras em redeem_reward_safe:
--  1) Agendamento do cliente e da loja (já era), em status ativo ('pending' ou
--     'confirmed' do enum appointment_status) e que ainda NÃO terminou
--     (ends_at, ou starts_at se não houver, depois de agora — o atendimento em
--     andamento ainda vale). Cancelado, concluído, falta ou já terminado:
--     recusa com motivo claro, SEM debitar.
--  2) SNAPSHOT dos termos no resgate: loyalty_redemptions.reward_kind,
--     reward_discount_pct e reward_service_id, gravados no ato. O replay (chave
--     de idempotência ou consumo único por agendamento) devolve o snapshot, não
--     os termos atuais da recompensa (que podem ter sido editados).
--  3) Brinde de serviço só no agendamento do MESMO serviço da recompensa;
--     senão recusa sem debitar. O resgate NÃO troca mais o serviço do
--     agendamento: só zera o preço.
--  E desconto/brinde em agendamento já sem valor (preço zerado por outro
--  benefício, ou nulo) recusa sem debitar: antes, um 2º benefício cobrava
--  pontos sem aplicar nada.
-- O replay de um resgate já feito (chave ou consumo único) é decidido ANTES
-- de todas as regras de estado atual (recompensa ativa, serviço disponível,
-- regras 1 e 3): vale mesmo que algo tenha mudado depois do resgate. Como o
-- replay confia na linha de resgate, loyalty_redemptions passa a ser gravada
-- SÓ pela RPC (a equipe autenticada só lê; REVOKE ALL + GRANT SELECT) e o
-- replay só aceita linha com pela_rpc = true. Uma linha antiga (de antes desta
-- migração: legítima ou forjada, não dá para distinguir) nunca é devolvida
-- como benefício: pela chave recusa; no consumo único do mesmo agendamento e
-- recompensa, falha FECHADA (sem debitar) para a loja conferir.
-- Assinatura, retorno, SECURITY DEFINER, search_path e ACL: os mesmos da
-- 20261124001800.
-- =============================================================================

ALTER TABLE public.loyalty_redemptions
  -- origem: true só no resgate gravado pela RPC; linhas que já existiam (que a
  -- equipe podia gravar direto) ficam false e NÃO entram no replay
  ADD COLUMN IF NOT EXISTS pela_rpc boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reward_kind text,
  ADD COLUMN IF NOT EXISTS reward_discount_pct numeric,
  ADD COLUMN IF NOT EXISTS reward_service_id uuid;

-- O resgate só nasce e muda pela RPC (definer): a equipe autenticada não
-- grava direto. Antes, as políticas de INSERT/UPDATE/DELETE deixavam um membro
-- da loja forjar um resgate (pontos 0, snapshot adulterado) que o replay do
-- consumo único devolvia como benefício já concedido, sem débito.
REVOKE ALL ON public.loyalty_redemptions FROM anon, authenticated;
GRANT SELECT ON public.loyalty_redemptions TO authenticated;
DROP POLICY IF EXISTS loyalty_redemptions_insert ON public.loyalty_redemptions;
DROP POLICY IF EXISTS loyalty_redemptions_update ON public.loyalty_redemptions;
DROP POLICY IF EXISTS loyalty_redemptions_delete ON public.loyalty_redemptions;

COMMENT ON COLUMN public.loyalty_redemptions.reward_kind IS
  'Snapshot do tipo da recompensa no ato do resgate (o replay devolve este, não o atual).';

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
  IF v_reward.shop_id <> p_shop_id THEN
    RAISE EXCEPTION 'recompensa de outro shop' USING ERRCODE = 'P0001';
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
      -- só um resgate GRAVADO PELA RPC é devolvido (linha antiga/forjada não)
      IF NOT v_existente.pela_rpc
         OR v_existente.reward_id IS DISTINCT FROM v_reward.id
         OR v_existente.appointment_id IS DISTINCT FROM p_appointment_id THEN
        RAISE EXCEPTION 'chave de idempotência já usada em outro resgate' USING ERRCODE = 'P0001';
      END IF;
      o_redemption_id := v_existente.id;
      o_cost_points := v_existente.points_spent;
      o_cost_cashback_cents := v_existente.cashback_spent_cents;
      -- os termos da ÉPOCA do resgate (snapshot, sempre gravado pela RPC)
      o_kind := v_existente.reward_kind;
      o_discount_pct := v_existente.reward_discount_pct;
      o_service_id := v_existente.reward_service_id;
      o_applied_value_cents := v_existente.applied_value_cents;
      RETURN NEXT;
      RETURN;
    END IF;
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
     ORDER BY lr.pela_rpc DESC, lr.created_at, lr.id
     LIMIT 1;
    IF v_existente.id IS NOT NULL THEN
      -- uma linha que NÃO foi gravada pela RPC (de antes desta migração, ou
      -- forjada quando a equipe podia gravar direto) não é devolvida como
      -- benefício nem ignorada (cobraria de novo um resgate legítimo antigo):
      -- falha FECHADA, sem debitar, para a loja conferir
      IF NOT v_existente.pela_rpc THEN
        RAISE EXCEPTION 'já existe um resgate desta recompensa neste agendamento, registrado antes: confira antes de resgatar de novo'
          USING ERRCODE = 'P0001';
      END IF;
      -- a chave desta intenção passa a apontar para o resgate devolvido (o
      -- reuso dela noutro resgate é recusado, como no caminho da chave)
      IF p_idempotency_key IS NOT NULL AND v_existente.idempotency_key IS NULL THEN
        UPDATE public.loyalty_redemptions SET idempotency_key = p_idempotency_key
         WHERE id = v_existente.id;
      END IF;
      o_redemption_id := v_existente.id;
      o_cost_points := v_existente.points_spent;
      o_cost_cashback_cents := v_existente.cashback_spent_cents;
      -- os termos da ÉPOCA do resgate (snapshot, sempre gravado pela RPC)
      o_kind := v_existente.reward_kind;
      o_discount_pct := v_existente.reward_discount_pct;
      o_service_id := v_existente.reward_service_id;
      o_applied_value_cents := v_existente.applied_value_cents;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- Daqui em diante: resgate NOVO. As regras de estado ATUAL (recompensa
  -- ativa, serviço disponível, agendamento ativo...) vêm DEPOIS dos replays,
  -- para a repetição de um resgate já feito valer mesmo que a recompensa, o
  -- serviço ou o agendamento tenham mudado depois.
  IF NOT v_reward.active THEN
    RAISE EXCEPTION 'recompensa inativa' USING ERRCODE = 'P0001';
  END IF;

  -- DESCONTO e SERVIÇO só valem aplicados a um agendamento: sem ele, o resgate
  -- debitava os pontos e não aplicava nada. Recusa ANTES de qualquer débito
  -- (a repetição de um resgate já feito, acima, continua devolvendo-o).
  IF v_reward.kind IN ('discount', 'service') AND p_appointment_id IS NULL THEN
    RAISE EXCEPTION 'recompensa de desconto ou serviço exige um agendamento'
      USING ERRCODE = 'P0001';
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
    -- o agendamento tem de estar ATIVO e não ter terminado: cancelado,
    -- concluído, falta ou já passado recusam, antes de qualquer débito
    IF v_appointment.status::text NOT IN ('pending', 'confirmed')
       OR coalesce(v_appointment.ends_at, v_appointment.starts_at) <= now() THEN
      RAISE EXCEPTION 'o agendamento não está ativo (cancelado, concluído, falta ou já terminou)'
        USING ERRCODE = 'P0001';
    END IF;

    -- brinde de serviço só vale no agendamento DO MESMO serviço (nada de
    -- trocar o serviço do agendamento)
    IF v_reward.kind = 'service' AND v_appointment.service_id IS DISTINCT FROM v_reward.service_id THEN
      RAISE EXCEPTION 'o brinde vale só para agendamento do serviço da recompensa'
        USING ERRCODE = 'P0001';
    END IF;

    -- desconto ou brinde num agendamento SEM valor (já zerado por outro
    -- benefício, ou sem preço): não haveria o que aplicar — recusa antes de
    -- debitar, em vez de cobrar pontos por nada
    IF v_reward.kind IN ('discount', 'service') AND coalesce(v_appointment.price, 0) <= 0 THEN
      RAISE EXCEPTION 'o agendamento já não tem valor a descontar'
        USING ERRCODE = 'P0001';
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
    SET price = 0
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
    notes, created_by, idempotency_key,
    reward_kind, reward_discount_pct, reward_service_id, pela_rpc
  ) VALUES (
    p_shop_id, p_client_id, v_reward.id, p_appointment_id,
    COALESCE(v_reward.cost_points, 0),
    COALESCE(v_reward.cost_cashback_cents, 0),
    v_applied_value_cents,
    p_notes, p_created_by, p_idempotency_key,
    v_reward.kind, v_reward.discount_pct, v_reward.service_id, true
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
  'Atomically validates tenant ownership, loyalty tier (min_tier), idempotency, that discount/service rewards target an active, not finished appointment (service rewards: the same service), spends loyalty balance, applies the benefit, and records the redemption with a snapshot of the reward terms.';

REVOKE ALL ON FUNCTION public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid, uuid, uuid, uuid, text, uuid, text) TO service_role;
