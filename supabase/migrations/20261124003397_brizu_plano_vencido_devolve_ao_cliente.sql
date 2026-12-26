-- R64: com o plano vencido, o dinheiro do cliente volta. Devolver no balcão, desfazer, abrir e movimentar o caixa usam a
-- regra da 20261124003389 (private.brizu_pode_encerrar): vencido passa, suspenso e bloqueado pela plataforma não.
-- A devolução em dinheiro exige caixa aberto, e o vencido já recebe em dinheiro o atendimento que estava marcado.
-- Ficar com o valor de uma devolução que falhou não conferia nada: o suspenso deixa de poder.
-- brizu_cancelar_e_devolver não muda: nela o suspenso devolve ao cliente.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_devolver_no_balcao(_comanda_id uuid, _valor_cents integer, _forma text, _motivo text, _chave uuid)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  c public.comandas%ROWTYPE;
  v_receita uuid;
BEGIN
  -- antes de travar: quem não pode devolver não segura a comanda de ninguém. Comanda que não existe e comanda de
  -- outra loja respondem igual
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(c.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(c.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id FOR NO KEY UPDATE;
  IF c.status IS DISTINCT FROM 'closed' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COMANDA_NAO_FECHADA');
  END IF;
  SELECT f.id INTO v_receita FROM public.finance_entries AS f WHERE f.comanda_id = c.id AND f.kind = 'income';
  RETURN private.brizu_devolver_da_receita(v_receita, _valor_cents, _forma, _motivo, _chave);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_desfazer_devolucao(_devolucao_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  d private.brizu_devolucoes_de_balcao%ROWTYPE;
  v_nao text;
BEGIN
  SELECT x.* INTO d FROM private.brizu_devolucoes_de_balcao AS x WHERE x.id = _devolucao_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(d.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(d.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.finance_entries AS f WHERE f.id = d.receita_id FOR UPDATE;
  PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = d.sessao_id FOR UPDATE;
  -- lido depois das travas: quem espera outro desfazer ou o fechamento do caixa vê o resultado deles
  v_nao := private.brizu_por_que_nao_desfaz(d.id);
  IF v_nao IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_nao);
  END IF;
  PERFORM private.brizu_tirar_do_livro(d.lancamento_id, NULL, d.comanda_id, 0, 'devolucao_de_balcao_desfeita');
  UPDATE private.brizu_devolucoes_de_balcao AS x
     SET desfeita_por = auth.uid(), desfeita_em = clock_timestamp()
   WHERE x.id = d.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_abrir_caixa(_shop_id uuid, _abertura_cents integer, _observacao text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _abertura_cents IS NULL OR _abertura_cents < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF length(_observacao) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opened_at, opening_amount_cents, status, notes)
  VALUES (_shop_id, auth.uid(), now(), _abertura_cents, 'open', nullif(btrim(_observacao), ''))
  ON CONFLICT (shop_id) WHERE status = 'open' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_ABERTO');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_movimentar_caixa(_session_id uuid, _tipo text, _valor_cents integer, _motivo text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public.cash_register_sessions%ROWTYPE;
  v_id uuid;
BEGIN
  -- a mesma trava do fechamento: quem chega depois dele vê a sessão fechada
  SELECT c.* INTO s FROM public.cash_register_sessions AS c WHERE c.id = _session_id FOR UPDATE;
  -- sessão que não existe e sessão de outra loja respondem igual
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_staff(s.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(s.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  IF _tipo IS NULL OR _tipo NOT IN ('sangria', 'suprimento') OR _valor_cents IS NULL OR _valor_cents <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF length(_motivo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;
  INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, reason, created_by, created_at)
  VALUES (s.shop_id, s.id, _tipo, _valor_cents, nullif(btrim(_motivo), ''), auth.uid(), clock_timestamp())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_ficar_com_o_valor(_estorno_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  r public.customer_payment_refunds%ROWTYPE;
  v_atendimento uuid;
  o record;
  v_fora integer;
  v_cabe integer;
BEGIN
  SELECT e.* INTO r FROM public.customer_payment_refunds AS e WHERE e.id = _estorno_id;
  IF NOT FOUND OR public.brizu_dona_da_loja(r.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN false;
  END IF;
  -- suspenso não decide ficar com dinheiro do cliente; devolver continua livre
  IF private.brizu_pode_encerrar(r.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- a mesma ordem de sempre: atendimento, pagamento, estorno, receita
  SELECT p.appointment_id INTO v_atendimento FROM public.customer_payments AS p WHERE p.id = r.payment_id;
  PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    -- sem o atendimento, o livro não sabe o que já entrou por ele: nada muda e o aviso continua, para devolver. Nenhum
    -- caminho do app cria pagamento sem atendimento nem apaga atendimento
    RETURN false;
  END IF;
  PERFORM 1 FROM public.customer_payments AS p WHERE p.id = r.payment_id FOR UPDATE;
  UPDATE public.customer_payment_refunds AS e SET conferida_em = now(), conferida_por = auth.uid()
   WHERE e.id = _estorno_id AND e.status IN ('FAILED', 'CANCELED') AND e.conferida_em IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT * INTO o FROM private.brizu_online_fora_do_livro(v_atendimento);
  v_fora := least(r.amount_cents, o.fora_cents);
  v_cabe := least(v_fora, o.cabe_cents);
  IF v_cabe > 0 THEN
    UPDATE public.finance_entries AS f
       SET pago_online_cents = f.pago_online_cents + v_cabe,
           payment_method = CASE WHEN f.pago_online_cents + v_cabe = f.amount_cents THEN 'online' ELSE f.payment_method END
     WHERE f.id = o.receita_id;
  END IF;
  IF v_fora > v_cabe THEN
    INSERT INTO public.finance_entries
      (shop_id, category_id, kind, amount_cents, pago_online_cents, payment_method, description, entry_date,
       created_by, appointment_id, external_ref)
    VALUES
      (r.shop_id, private.brizu_categoria_do_livro(r.shop_id, 'Sinal retido', 'income', '#f59e0b'), 'income',
       v_fora - v_cabe, v_fora - v_cabe, 'online', 'Valor online mantido depois de a devolução falhar',
       private.brizu_dia_da_loja(r.shop_id, statement_timestamp()), auth.uid(),
       -- sem receita (comanda com 100% de desconto), esta passa a ser a do atendimento: a devolução a acha
       CASE WHEN o.receita_id IS NULL THEN v_atendimento END, 'ficou:' || r.id);
  END IF;
  RETURN true;
END;
$$;

COMMIT;
