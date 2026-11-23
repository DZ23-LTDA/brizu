-- ============================================================================
-- Fechamento de comanda numa ÚNICA transação.
--
-- O fluxo eram quatro idas ao banco, sem transação entre elas:
--   1. resgatar cupom  (EFEITO COLATERAL: consome um uso e grava o resgate)
--   2. recalcular total
--   3. fechar a comanda
--   4. lançar a receita no razão
--
-- Qualquer falha depois do passo 1 deixava o cupom CONSUMIDO numa comanda que
-- nunca fechou — e isso não é hipótese: aconteceu de verdade quando o método de
-- pagamento era recusado pela CHECK. Quatro comandas abertas, dois resgates
-- gastos, `used_count=2`.
--
-- Aqui tudo acontece num só bloco: se qualquer passo falhar, o Postgres desfaz
-- o resgate do cupom junto. É a única forma de garantir "nenhum cupom
-- consumido se a comanda não fechar".
--
-- O desconto do CUPOM tem precedência sobre o manual — quem decide o valor é o
-- servidor, nunca o navegador.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.dz23_close_comanda(
  _shop_id uuid,
  _comanda_id uuid,
  _payment_method text,
  _discount_cents integer DEFAULT 0,
  _coupon_code text DEFAULT NULL,
  _created_by uuid DEFAULT NULL
)
RETURNS TABLE(
  ok boolean,
  total_cents integer,
  discount_cents integer,
  coupon_error text,
  cash_linked boolean,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c            public.comandas%ROWTYPE;
  v_subtotal   integer := 0;
  v_discount   integer := GREATEST(COALESCE(_discount_cents, 0), 0);
  v_total      integer := 0;
  v_coupon_err text := NULL;
  v_session    uuid;
  v_cash       boolean := false;
  v_redeem     record;
BEGIN
  -- Autorização: quem fecha comanda é quem trabalha na loja.
  IF NOT (coalesce(auth.role(),'') = 'service_role'
          OR session_user IN ('supabase_admin','postgres')
          OR (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF _payment_method IS NULL OR _payment_method NOT IN ('cash','pix','credit','debit','other') THEN
    RETURN QUERY SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida'; RETURN;
  END IF;

  -- Trava a comanda: dois caixas fechando a mesma comanda ao mesmo tempo não
  -- geram dois lançamentos no razão.
  SELECT * INTO c FROM public.comandas
   WHERE id = _comanda_id AND shop_id = _shop_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, NULL::text, false, 'comanda_nao_encontrada'; RETURN;
  END IF;
  IF c.status <> 'open' THEN
    RETURN QUERY SELECT false, c.total_cents, c.discount_cents, NULL::text, false, 'comanda_nao_esta_aberta'; RETURN;
  END IF;

  SELECT COALESCE(SUM(i.total_cents), 0) INTO v_subtotal
    FROM public.comanda_items i WHERE i.comanda_id = _comanda_id;

  IF v_subtotal <= 0 THEN
    RETURN QUERY SELECT false, 0, 0, NULL::text, false, 'comanda_sem_itens'; RETURN;
  END IF;

  -- Cupom: o CÓDIGO vem de fora, o VALOR sai daqui. Se o resgate falhar, a
  -- comanda ainda fecha — perder a venda porque o cupom acabou seria pior que
  -- ignorar o cupom —, mas o motivo volta para a tela poder dizer o porquê.
  IF _coupon_code IS NOT NULL AND btrim(_coupon_code) <> '' THEN
    SELECT * INTO v_redeem
      FROM public.dz23_redeem_coupon(_shop_id, _coupon_code, v_subtotal, _comanda_id);
    IF v_redeem.ok THEN
      v_discount := v_redeem.discount_cents;
    ELSE
      v_coupon_err := v_redeem.reason;
    END IF;
  END IF;

  v_discount := LEAST(GREATEST(v_discount, 0), v_subtotal);
  v_total := v_subtotal - v_discount;

  UPDATE public.comandas
     SET status = 'closed',
         payment_method = _payment_method,
         discount_cents = v_discount,
         total_cents = v_total,
         closed_at = now(),
         updated_at = now()
   WHERE id = _comanda_id;

  -- Receita no caixa aberto, se houver. Faz parte da MESMA transação: comanda
  -- fechada sem lançamento (ou o contrário) é caixa que não bate.
  IF v_total > 0 THEN
    SELECT s.id INTO v_session FROM public.cash_register_sessions s
     WHERE s.shop_id = _shop_id AND s.status = 'open' LIMIT 1;
    IF v_session IS NOT NULL THEN
      INSERT INTO public.finance_entries
        (shop_id, cash_session_id, kind, amount_cents, description, payment_method, entry_date, created_by)
      VALUES
        (_shop_id, v_session, 'income', v_total,
         'Comanda ' || left(_comanda_id::text, 8) || ' (' || _payment_method || ')',
         _payment_method, current_date, _created_by);
      v_cash := true;
    END IF;
  END IF;

  RETURN QUERY SELECT true, v_total, v_discount, v_coupon_err, v_cash, NULL::text;
END
$$;

REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid) TO authenticated, service_role;
