-- Verificação do estorno Stripe da cobrança do cliente final
-- (migração 20261124001550, B11.5). Roda tudo numa transação e desfaz no fim.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/estorno-cobranca-cliente.sql
--
-- Termina com ERRO se alguma regra falhar. Rode o arquivo inteiro (ele termina
-- em ROLLBACK), de preferência num banco de teste/homologação.
BEGIN;

DO $$
DECLARE
  v_shop uuid;
  v_pag uuid := gen_random_uuid();
  v_pag2 uuid := gen_random_uuid();
  v_r1 record;
  v_r2 record;
  v_r3 record;
  v_st text;
  v_refunded integer;
  v_status text;
  v_erro text;
BEGIN
  SELECT id INTO v_shop FROM public.shops LIMIT 1;
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'sem loja no banco: a verificação não pode criar a cobrança';
  END IF;
  INSERT INTO public.customer_payments
    (id, shop_id, amount_cents, method, status, provider, provider_payment_id, refunded_cents)
  VALUES (v_pag, v_shop, 5000, 'CARD', 'PAID', 'STRIPE', 'pi_verif123', 0);

  -- 1) reserva parcial; a mesma chave devolve a MESMA reserva
  SELECT * INTO v_r1 FROM public.brizu_reservar_estorno(v_pag, 2000, 'k1', NULL, true);
  IF NOT v_r1.criado OR v_r1.amount_cents <> 2000 OR v_r1.status <> 'RESERVED' THEN
    RAISE EXCEPTION '1: reserva parcial errada: %', v_r1;
  END IF;
  SELECT * INTO v_r2 FROM public.brizu_reservar_estorno(v_pag, 2000, 'k1', NULL, true);
  IF v_r2.criado OR v_r2.id <> v_r1.id THEN
    RAISE EXCEPTION '1: a mesma chave criou outra reserva';
  END IF;

  -- 2) a mesma chave com outro valor é recusada
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag, 1000, 'k1', NULL, true);
    RAISE EXCEPTION '2: chave reusada com outro valor foi aceita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'IDEMPOTENCY_KEY_REUSED' THEN RAISE EXCEPTION '2: erro inesperado: %', v_erro; END IF;
  END;

  -- 3) a reserva aberta conta no saldo: 2000 reservados, sobram 3000
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag, 3001, 'k2', NULL, true);
    RAISE EXCEPTION '3: reserva acima do saldo foi aceita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'INVALID_REFUND_AMOUNT' THEN RAISE EXCEPTION '3: erro inesperado: %', v_erro; END IF;
  END;
  -- sem valor: reserva o saldo restante (3000)
  SELECT * INTO v_r3 FROM public.brizu_reservar_estorno(v_pag, NULL, 'k3', NULL, true);
  IF v_r3.amount_cents <> 3000 THEN RAISE EXCEPTION '3: saldo restante errado: %', v_r3.amount_cents; END IF;

  -- 4) pending não mexe no saldo; succeeded soma UMA vez
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_1', 'pending', 2000, NULL, 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_st <> 'PENDING' OR v_refunded <> 0 OR v_status <> 'PAID' THEN
    RAISE EXCEPTION '4: pending mexeu no saldo: % % %', v_st, v_refunded, v_status;
  END IF;
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_1', 'succeeded', 2000, NULL, 'pi_verif123');
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_1', 'succeeded', 2000, NULL, 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_refunded <> 2000 OR v_status <> 'PARTIALLY_REFUNDED' THEN
    RAISE EXCEPTION '4: succeeded repetido somou errado: % %', v_refunded, v_status;
  END IF;
  -- pending atrasado não regride o confirmado
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_1', 'pending', NULL, NULL, 'pi_verif123');
  IF v_st <> 'SUCCEEDED' THEN RAISE EXCEPTION '4: pending atrasado regrediu: %', v_st; END IF;

  -- 5) outro id da Stripe e outro valor são recusados
  BEGIN
    PERFORM public.brizu_aplicar_estorno(v_r1.id, 're_outro', 'succeeded', 2000, NULL, 'pi_verif123');
    RAISE EXCEPTION '5: id da Stripe divergente aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_STRIPE_ID_MISMATCH' THEN RAISE EXCEPTION '5: erro inesperado: %', v_erro; END IF;
  END;
  BEGIN
    PERFORM public.brizu_aplicar_estorno(v_r3.id, 're_3', 'succeeded', 2999, NULL, 'pi_verif123');
    RAISE EXCEPTION '5: valor divergente aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_AMOUNT_MISMATCH' THEN RAISE EXCEPTION '5: erro inesperado: %', v_erro; END IF;
  END;

  -- 6) o restante confirmado fecha REFUNDED; nada mais cabe
  v_st := public.brizu_aplicar_estorno(v_r3.id, 're_3', 'succeeded', 3000, NULL, 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_refunded <> 5000 OR v_status <> 'REFUNDED' THEN
    RAISE EXCEPTION '6: total errado: % %', v_refunded, v_status;
  END IF;
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag, 1, 'k4', NULL, true);
    RAISE EXCEPTION '6: reserva em cobrança já devolvida foi aceita';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'PAYMENT_NOT_REFUNDABLE' THEN RAISE EXCEPTION '6: erro inesperado: %', v_erro; END IF;
  END;

  -- 7) falha DEPOIS de confirmado devolve o valor ao saldo
  v_st := public.brizu_aplicar_estorno(v_r3.id, 're_3', 'failed', NULL, 'banco recusou', 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_st <> 'FAILED' OR v_refunded <> 2000 OR v_status <> 'PARTIALLY_REFUNDED' THEN
    RAISE EXCEPTION '7: falha pós-confirmação errada: % % %', v_st, v_refunded, v_status;
  END IF;
  -- e um succeeded atrasado não reabre o que falhou
  v_st := public.brizu_aplicar_estorno(v_r3.id, 're_3', 'succeeded', 3000, NULL, 'pi_verif123');
  SELECT refunded_cents INTO v_refunded FROM public.customer_payments WHERE id = v_pag;
  IF v_st <> 'FAILED' OR v_refunded <> 2000 THEN
    RAISE EXCEPTION '7: succeeded atrasado reabriu: % %', v_st, v_refunded;
  END IF;
  -- o valor voltou para a plataforma: estorno novo espera o repasse ser refeito (20261124003311)
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag, 3000, 'k5', NULL, false);
    RAISE EXCEPTION '7: reservou sem o repasse refeito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_TRANSFER_PENDING' THEN RAISE EXCEPTION '7: erro inesperado: %', v_erro; END IF;
  END;
  UPDATE public.customer_payment_refunds SET repasse_refeito_em = now() WHERE id = v_r3.id;

  -- 8) 'nao_criado' só fecha reserva que nunca chegou à Stripe, e libera o saldo
  SELECT * INTO v_r2 FROM public.brizu_reservar_estorno(v_pag, 3000, 'k5', NULL, false);
  v_st := public.brizu_aplicar_estorno(v_r2.id, NULL, 'nao_criado', NULL, 'nao_criado_na_stripe', NULL);
  IF v_st <> 'FAILED' THEN RAISE EXCEPTION '8: nao_criado não fechou: %', v_st; END IF;
  v_st := public.brizu_aplicar_estorno(v_r1.id, NULL, 'nao_criado', NULL, NULL, NULL);
  IF v_st <> 'SUCCEEDED' THEN RAISE EXCEPTION '8: nao_criado fechou estorno real: %', v_st; END IF;
  SELECT * INTO v_r2 FROM public.brizu_reservar_estorno(v_pag, 3000, 'k6', NULL, true);
  IF v_r2.amount_cents <> 3000 THEN RAISE EXCEPTION '8: saldo não foi liberado'; END IF;

  -- 9) permissões: só service_role executa as RPCs; ninguém grava direto
  IF has_function_privilege('authenticated', 'public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_aplicar_estorno(uuid, text, text, integer, text, text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.customer_payment_refunds', 'INSERT')
     OR has_table_privilege('authenticated', 'public.customer_payment_refunds', 'UPDATE') THEN
    RAISE EXCEPTION '9: permissão aberta demais';
  END IF;

  -- 10) cobrança não-Stripe ou sem PaymentIntent não reserva
  UPDATE public.customer_payments SET provider = 'LOCAL' WHERE id = v_pag;
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag, 1, 'k7', NULL, true);
    RAISE EXCEPTION '10: cobrança LOCAL reservou estorno Stripe';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'PAYMENT_NOT_REFUNDABLE' THEN RAISE EXCEPTION '10: erro inesperado: %', v_erro; END IF;
  END;

  -- 11) estorno de OUTRA cobrança (PaymentIntent diferente) é recusado
  UPDATE public.customer_payments SET provider = 'STRIPE' WHERE id = v_pag;
  BEGIN
    PERFORM public.brizu_aplicar_estorno(v_r2.id, 're_x', 'succeeded', 3000, NULL, 'pi_de_outra');
    RAISE EXCEPTION '11: PaymentIntent divergente aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_PAYMENT_INTENT_MISMATCH' THEN RAISE EXCEPTION '11: erro inesperado: %', v_erro; END IF;
  END;
  BEGIN
    PERFORM public.brizu_aplicar_estorno(v_r2.id, 're_x', 'succeeded', 3000, NULL, NULL);
    RAISE EXCEPTION '11: estado da Stripe sem PaymentIntent aceito';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_PAYMENT_INTENT_MISMATCH' THEN RAISE EXCEPTION '11: erro inesperado: %', v_erro; END IF;
  END;

  -- 12) CHARGEBACK não é sobrescrito; refunded_cents ainda registra o dinheiro
  UPDATE public.customer_payments SET status = 'CHARGEBACK' WHERE id = v_pag;
  v_st := public.brizu_aplicar_estorno(v_r2.id, 're_k6', 'succeeded', 3000, NULL, 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_st <> 'SUCCEEDED' OR v_refunded <> 5000 OR v_status <> 'CHARGEBACK' THEN
    RAISE EXCEPTION '12: CHARGEBACK sobrescrito ou valor perdido: % % %', v_st, v_refunded, v_status;
  END IF;
  v_st := public.brizu_aplicar_estorno(v_r2.id, 're_k6', 'failed', NULL, 'x', 'pi_verif123');
  SELECT refunded_cents, status INTO v_refunded, v_status FROM public.customer_payments WHERE id = v_pag;
  IF v_refunded <> 2000 OR v_status <> 'CHARGEBACK' THEN
    RAISE EXCEPTION '12: falha pós-confirmação mexeu no CHARGEBACK: % %', v_refunded, v_status;
  END IF;
  UPDATE public.customer_payment_refunds SET repasse_refeito_em = now() WHERE id = v_r2.id;
  UPDATE public.customer_payments SET status = 'PARTIALLY_REFUNDED' WHERE id = v_pag;

  -- 13) reserva fechada como 'nao_criado' que a Stripe acabou criando: conta se couber
  SELECT * INTO v_r3 FROM public.brizu_reservar_estorno(v_pag, 1000, 'k8', NULL, true);
  v_st := public.brizu_aplicar_estorno(v_r3.id, NULL, 'nao_criado', NULL, 'nao_criado_na_stripe', NULL);
  v_st := public.brizu_aplicar_estorno(v_r3.id, 're_tarde', 'succeeded', 1000, NULL, 'pi_verif123');
  SELECT refunded_cents INTO v_refunded FROM public.customer_payments WHERE id = v_pag;
  IF v_st <> 'SUCCEEDED' OR v_refunded <> 3000 THEN
    RAISE EXCEPTION '13: estorno tardio não contado: % %', v_st, v_refunded;
  END IF;

  -- 14) ... e se não couber mais no saldo, recusa (vira alerta no servidor)
  SELECT * INTO v_r3 FROM public.brizu_reservar_estorno(v_pag, 2000, 'k9', NULL, true);
  v_st := public.brizu_aplicar_estorno(v_r3.id, NULL, 'nao_criado', NULL, 'nao_criado_na_stripe', NULL);
  SELECT * INTO v_r1 FROM public.brizu_reservar_estorno(v_pag, 2000, 'k10', NULL, true);
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_k10', 'succeeded', 2000, NULL, 'pi_verif123');
  BEGIN
    PERFORM public.brizu_aplicar_estorno(v_r3.id, 're_k9', 'succeeded', 2000, NULL, 'pi_verif123');
    RAISE EXCEPTION '14: estorno acima do saldo contado';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'REFUND_OVER_BALANCE' THEN RAISE EXCEPTION '14: erro inesperado: %', v_erro; END IF;
  END;


  -- 15) 'nao_criado' seguido de 'pending' e 'succeeded' da Stripe: reabre e CONTA
  -- (pagamento próprio desta regra: 1000 pagos, nada devolvido)
  INSERT INTO public.customer_payments
    (id, shop_id, amount_cents, method, status, provider, provider_payment_id, refunded_cents)
  VALUES (v_pag2, v_shop, 1000, 'CARD', 'PAID', 'STRIPE', 'pi_verif456', 0);
  v_refunded := 0;
  SELECT * INTO v_r1 FROM public.brizu_reservar_estorno(v_pag2, 1000, 'k11', NULL, true);
  v_st := public.brizu_aplicar_estorno(v_r1.id, NULL, 'nao_criado', NULL, 'nao_criado_na_stripe', NULL);
  IF v_st <> 'FAILED' THEN RAISE EXCEPTION '15: nao_criado não fechou: %', v_st; END IF;
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_k11', 'pending', 1000, NULL, 'pi_verif456');
  IF v_st <> 'PENDING' THEN RAISE EXCEPTION '15: pending não reabriu: %', v_st; END IF;
  -- reaberta, ela volta a segurar o saldo
  BEGIN
    PERFORM public.brizu_reservar_estorno(v_pag2, 1, 'k12', NULL, true);
    RAISE EXCEPTION '15: saldo da reserva reaberta não foi segurado';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_erro = MESSAGE_TEXT;
    IF v_erro <> 'INVALID_REFUND_AMOUNT' THEN RAISE EXCEPTION '15: erro inesperado: %', v_erro; END IF;
  END;
  v_st := public.brizu_aplicar_estorno(v_r1.id, 're_k11', 'succeeded', 1000, NULL, 'pi_verif456');
  SELECT refunded_cents INTO v_refunded FROM public.customer_payments WHERE id = v_pag2;
  IF v_st <> 'SUCCEEDED' OR v_refunded <> 1000 THEN
    RAISE EXCEPTION '15: estorno reaberto não entrou no livro: % %', v_st, v_refunded;
  END IF;

  RAISE NOTICE 'estorno-cobranca-cliente: todas as regras conferem';
END;
$$;

ROLLBACK;
