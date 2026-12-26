-- B11.5 — estorno Stripe da cobrança do cliente final (customer_payments), com
-- RESERVA antes da Stripe e conciliação pelo webhook.
--
-- Cada pedido de estorno vira uma linha em customer_payment_refunds ANTES de
-- chamar a Stripe, com chave única por pedido (o Idempotency-Key do navegador):
-- repetir o pedido devolve a MESMA reserva e a Stripe recebe a MESMA
-- idempotencyKey (derivada do id da reserva), então um estorno nunca acontece
-- duas vezes. A soma das reservas abertas (RESERVED/PENDING) mais o já devolvido
-- nunca passa do valor pago: a reserva trava a linha do pagamento (FOR UPDATE).
--
-- O valor só entra em customer_payments.refunded_cents quando a Stripe confirma
-- (status succeeded), uma única vez por estorno. Estorno que falha depois de
-- confirmado (a Stripe permite succeeded -> failed) devolve o valor ao saldo.
--
-- Escrita só pelo servidor (service_role, pelas duas RPCs); leitura do dono.

CREATE TABLE IF NOT EXISTS public.customer_payment_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.customer_payments(id) ON DELETE RESTRICT,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  status text NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED')),
  idempotency_key text NOT NULL UNIQUE,
  stripe_refund_id text UNIQUE,
  refund_application_fee boolean NOT NULL DEFAULT true,
  failure_reason text,
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_payment_refunds_payment_idx
  ON public.customer_payment_refunds (payment_id, created_at DESC);

-- a varredura de conciliação lê só as reservas abertas, das mais antigas
CREATE INDEX IF NOT EXISTS customer_payment_refunds_abertas_idx
  ON public.customer_payment_refunds (updated_at)
  WHERE status IN ('RESERVED', 'PENDING');

COMMENT ON TABLE public.customer_payment_refunds IS
  'Estornos Stripe da cobrança do cliente final: reserva antes da Stripe (B11.5); refunded_cents só sobe na confirmação.';

ALTER TABLE public.customer_payment_refunds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "customer_payment_refunds: primary owner read" ON public.customer_payment_refunds;
CREATE POLICY "customer_payment_refunds: primary owner read" ON public.customer_payment_refunds
  FOR SELECT TO authenticated USING (public.is_shop_primary_owner(shop_id, auth.uid()));

-- os privilégios padrão do Supabase dão ALL a anon/authenticated em tabela nova
REVOKE ALL ON public.customer_payment_refunds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.customer_payment_refunds TO authenticated;
GRANT ALL ON public.customer_payment_refunds TO service_role;

-- ---------------------------------------------------------------------------
-- Reserva. Devolve a reserva (nova ou a já existente para a mesma chave).
-- Erros (SQLSTATE P0001, mensagem estável): PAYMENT_NOT_FOUND,
-- PAYMENT_NOT_REFUNDABLE, INVALID_REFUND_AMOUNT, IDEMPOTENCY_KEY_REUSED.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.brizu_reservar_estorno(
  _payment_id uuid,
  _amount_cents integer,
  _chave text,
  _requested_by uuid,
  _devolver_taxa boolean
)
RETURNS TABLE (id uuid, amount_cents integer, status text, criado boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  p public.customer_payments%ROWTYPE;
  existente public.customer_payment_refunds%ROWTYPE;
  em_aberto integer;
  disponivel integer;
  valor integer;
  nova_id uuid;
BEGIN
  IF _chave IS NULL OR length(_chave) = 0 THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;

  -- trava o pagamento: reservas concorrentes do mesmo pagamento se enfileiram
  SELECT * INTO p FROM public.customer_payments WHERE customer_payments.id = _payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  SELECT * INTO existente FROM public.customer_payment_refunds r WHERE r.idempotency_key = _chave;
  IF FOUND THEN
    IF existente.payment_id <> _payment_id
       OR (_amount_cents IS NOT NULL AND existente.amount_cents <> _amount_cents) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
    END IF;
    RETURN QUERY SELECT existente.id, existente.amount_cents, existente.status, false;
    RETURN;
  END IF;

  IF p.provider <> 'STRIPE'
     OR p.status NOT IN ('PAID', 'PARTIALLY_REFUNDED')
     OR p.provider_payment_id IS NULL
     OR p.provider_payment_id !~ '^pi_[A-Za-z0-9]+$' THEN
    RAISE EXCEPTION 'PAYMENT_NOT_REFUNDABLE';
  END IF;

  SELECT COALESCE(SUM(r.amount_cents), 0) INTO em_aberto
    FROM public.customer_payment_refunds r
   WHERE r.payment_id = _payment_id AND r.status IN ('RESERVED', 'PENDING');
  disponivel := p.amount_cents - p.refunded_cents - em_aberto;
  valor := COALESCE(_amount_cents, disponivel);
  IF valor IS NULL OR valor <= 0 OR valor > disponivel THEN
    RAISE EXCEPTION 'INVALID_REFUND_AMOUNT';
  END IF;

  INSERT INTO public.customer_payment_refunds
    (payment_id, shop_id, amount_cents, status, idempotency_key, refund_application_fee, requested_by)
  VALUES
    (_payment_id, p.shop_id, valor, 'RESERVED', _chave, COALESCE(_devolver_taxa, true), _requested_by)
  RETURNING customer_payment_refunds.id INTO nova_id;

  RETURN QUERY SELECT nova_id, valor, 'RESERVED'::text, true;
END;
$$;

-- ---------------------------------------------------------------------------
-- Aplica o estado do estorno na Stripe (criação, webhook ou conciliação).
-- _stripe_status: pending | requires_action | succeeded | failed | canceled
-- (ou 'nao_criado', usado quando a Stripe confirmadamente não tem o estorno).
-- _payment_intent: o PaymentIntent do estorno na Stripe; tem de ser o do
-- pagamento da reserva (a metadata sozinha não basta).
-- Idempotente: aplicar o mesmo estado de novo não muda nada. Devolve o status
-- final da reserva. Erros: REFUND_NOT_FOUND, REFUND_STRIPE_ID_MISMATCH,
-- REFUND_AMOUNT_MISMATCH, REFUND_PAYMENT_INTENT_MISMATCH, REFUND_OVER_BALANCE.
--
-- O status do PAGAMENTO só é recalculado quando ele está num estado de
-- recebimento (PAID / PARTIALLY_REFUNDED / REFUNDED); em CHARGEBACK ou outro
-- estado final, só refunded_cents registra o dinheiro devolvido.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.brizu_aplicar_estorno(uuid, text, text, integer, text);
DROP FUNCTION IF EXISTS public.brizu_aplicar_estorno(uuid, text, text, integer, text, text);

CREATE FUNCTION public.brizu_aplicar_estorno(
  _refund_id uuid,
  _stripe_refund_id text,
  _stripe_status text,
  _amount_cents integer,
  _failure_reason text,
  _payment_intent text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.customer_payment_refunds%ROWTYPE;
  p public.customer_payments%ROWTYPE;
  novo text;
  total integer;
  recalcula boolean;
BEGIN
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_FOUND';
  END IF;
  -- mesma ordem de trava da reserva (pagamento, depois estorno): sem deadlock
  SELECT * INTO p FROM public.customer_payments WHERE customer_payments.id = r.payment_id FOR UPDATE;
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id FOR UPDATE;

  IF _payment_intent IS NOT NULL AND _payment_intent IS DISTINCT FROM p.provider_payment_id THEN
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_status <> 'nao_criado' AND _payment_intent IS NULL THEN
    -- estado vindo da Stripe tem de dizer de qual cobrança é
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_refund_id IS NOT NULL AND r.stripe_refund_id IS NOT NULL
     AND r.stripe_refund_id <> _stripe_refund_id THEN
    RAISE EXCEPTION 'REFUND_STRIPE_ID_MISMATCH';
  END IF;
  IF _amount_cents IS NOT NULL AND _amount_cents <> r.amount_cents THEN
    RAISE EXCEPTION 'REFUND_AMOUNT_MISMATCH';
  END IF;

  novo := CASE _stripe_status
    WHEN 'succeeded' THEN 'SUCCEEDED'
    WHEN 'failed' THEN 'FAILED'
    WHEN 'canceled' THEN 'CANCELED'
    WHEN 'nao_criado' THEN 'FAILED'
    WHEN 'pending' THEN 'PENDING'
    WHEN 'requires_action' THEN 'PENDING'
    ELSE NULL
  END;
  IF novo IS NULL THEN
    RETURN r.status; -- estado desconhecido: nada muda
  END IF;

  -- 'nao_criado' só fecha reserva que nunca chegou à Stripe
  IF _stripe_status = 'nao_criado' AND (r.status <> 'RESERVED' OR r.stripe_refund_id IS NOT NULL) THEN
    RETURN r.status;
  END IF;

  recalcula := p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED');

  IF novo = 'SUCCEEDED' THEN
    IF r.status = 'SUCCEEDED' THEN
      RETURN r.status;
    END IF;
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NOT NULL THEN
      -- fechado pela própria Stripe: ela não confirma estorno que deu como falho
      RETURN r.status;
    END IF;
    -- RESERVED/PENDING, ou reserva fechada como 'nao_criado' que a Stripe acabou
    -- criando (chamada que demorou): o dinheiro saiu, conta se couber no saldo
    total := p.refunded_cents + r.amount_cents;
    IF total > p.amount_cents THEN
      RAISE EXCEPTION 'REFUND_OVER_BALANCE';
    END IF;
    UPDATE public.customer_payments
       SET refunded_cents = total,
           status = CASE
             WHEN NOT recalcula THEN customer_payments.status
             WHEN total >= p.amount_cents THEN 'REFUNDED'
             ELSE 'PARTIALLY_REFUNDED'
           END,
           updated_at = now()
     WHERE customer_payments.id = p.id;
  ELSIF novo IN ('FAILED', 'CANCELED') THEN
    IF r.status IN ('FAILED', 'CANCELED') THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o dinheiro voltou ao saldo da cobrança
      total := GREATEST(p.refunded_cents - r.amount_cents, 0);
      UPDATE public.customer_payments
         SET refunded_cents = total,
             status = CASE
               WHEN NOT recalcula THEN customer_payments.status
               WHEN total = 0 THEN 'PAID'
               ELSE 'PARTIALLY_REFUNDED'
             END,
             updated_at = now()
       WHERE customer_payments.id = p.id;
    END IF;
  ELSE
    -- PENDING. Reserva fechada como 'nao_criado' (FAILED/CANCELED sem id da
    -- Stripe) que a Stripe acabou criando: o dinheiro está saindo, então ela
    -- REABRE como PENDING e volta a segurar o saldo, se ainda couber; senão,
    -- REFUND_OVER_BALANCE (alerta). Sem isto, o id ficava gravado numa reserva
    -- FAILED e o 'succeeded' seguinte era ignorado: estorno fora do livro.
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NULL THEN
      SELECT COALESCE(SUM(x.amount_cents), 0) INTO total
        FROM public.customer_payment_refunds x
       WHERE x.payment_id = p.id AND x.status IN ('RESERVED', 'PENDING');
      IF p.refunded_cents + total + r.amount_cents > p.amount_cents THEN
        RAISE EXCEPTION 'REFUND_OVER_BALANCE';
      END IF;
      -- segue para a gravação de PENDING abaixo
    ELSIF r.status <> 'RESERVED' THEN
      UPDATE public.customer_payment_refunds
         SET stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
             updated_at = now()
       WHERE customer_payment_refunds.id = r.id AND customer_payment_refunds.stripe_refund_id IS NULL;
      RETURN r.status;
    END IF;
  END IF;

  UPDATE public.customer_payment_refunds
     SET status = novo,
         stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
         failure_reason = CASE WHEN novo IN ('FAILED', 'CANCELED') THEN _failure_reason ELSE NULL END,
         updated_at = now()
   WHERE customer_payment_refunds.id = r.id;
  RETURN novo;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_aplicar_estorno(uuid, text, text, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aplicar_estorno(uuid, text, text, integer, text, text) TO service_role;
