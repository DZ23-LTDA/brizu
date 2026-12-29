-- 1.279: "Desfazer conclusão", para quem concluiu o atendimento errado ou antes da hora.
--  1. Quem: dona, sócia, administração e gerência (brizu_gerencia_da_loja), com motivo. Os outros recebem "não encontrado".
--  2. Quando: no dia da conclusão ou até 3 horas depois dela, o que terminar mais tarde, no fuso do estabelecimento.
--  3. Recusa quando o dinheiro já andou: comanda fechada (e só ela tem nota), devolução ao cliente, comissão paga, pontos gastos.
--  4. Volta tudo o que a conclusão fez: receita, pontos, material. A comissão, o pacote e a confiança do cliente voltam pelos
--     gatilhos que já existem (20261124003532, 20261124003179). O sinal pago online continua sendo sinal do horário.
--  5. Concluir de novo começa do zero, por qualquer pessoa, sem dobrar nada. O cliente não é avisado.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- o rastro da receita retirada ganha um motivo. Parte da regra em vigor, para não apagar motivo de outra migração
DO $regra$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(oid) FROM pg_constraint
                    WHERE conname = 'brizu_historico_do_livro_motivo_check' AND conrelid = 'public.brizu_historico_do_livro'::regclass);
  -- NOT VALID sai: só a reversão desta migração o deixa, e por causa do motivo que volta a valer
  v_nova text := replace(replace(v_regra, 'ARRAY[', 'ARRAY[''conclusao_desfeita''::text, '), ' NOT VALID', '');
BEGIN
  IF v_regra IS NULL OR v_nova = v_regra OR v_regra LIKE '%conclusao_desfeita%' THEN
    RAISE EXCEPTION '3540: a regra dos motivos do livro não é a esperada: %', v_regra;
  END IF;
  ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
  EXECUTE 'ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check ' || v_nova;
END $regra$;

-- quando foi concluído pela última vez. O histórico é gravado por gatilho; a execução cobre o que veio antes dele
CREATE FUNCTION private.brizu_concluido_em(_appointment_id uuid) RETURNS timestamp with time zone
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(
    (SELECT max(h.criado_em) FROM public.appointment_status_history h
      WHERE h.appointment_id = _appointment_id AND h.para = 'completed' AND h.de IS DISTINCT FROM h.para),
    (SELECT r.completed_at FROM public.appointment_consumption_runs r WHERE r.appointment_id = _appointment_id))
$$;
REVOKE ALL ON FUNCTION private.brizu_concluido_em(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o que ESTE atendimento deu de pontos e cashback, por cliente, menos o que já foi desfeito. Resgate não entra
CREATE FUNCTION private.brizu_pontos_do_atendimento(_appointment_id uuid)
RETURNS TABLE (shop_id uuid, client_id uuid, pontos integer, cashback_centavos integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT t.shop_id, t.client_id, sum(t.points_delta)::integer, sum(t.cashback_delta_cents)::integer
    FROM public.loyalty_transactions t
   WHERE t.appointment_id = _appointment_id
     AND (t.kind = 'earn_points' OR (t.kind = 'adjust' AND t.reason = 'Conclusão desfeita'))
   GROUP BY t.shop_id, t.client_id
  HAVING sum(t.points_delta) <> 0 OR sum(t.cashback_delta_cents) <> 0
$$;
REVOKE ALL ON FUNCTION private.brizu_pontos_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- por que não dá para desfazer; nulo = dá. A tela pergunta antes, e a rotina pergunta de novo com tudo travado
CREATE FUNCTION private.brizu_por_que_nao_desfaz_conclusao(_appointment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  a record;
  v_quando timestamp with time zone := private.brizu_concluido_em(_appointment_id);
BEGIN
  SELECT x.shop_id, x.status INTO a FROM public.appointments x WHERE x.id = _appointment_id;
  IF a.status IS DISTINCT FROM 'completed' THEN
    RETURN 'NAO_CONCLUIDO';
  END IF;
  IF v_quando IS NULL
     OR (private.brizu_dia_da_loja(a.shop_id, v_quando) IS DISTINCT FROM private.brizu_dia_da_loja(a.shop_id, clock_timestamp())
         AND clock_timestamp() > v_quando + interval '3 hours') THEN
    RETURN 'FORA_DO_PRAZO';
  END IF;
  IF EXISTS (SELECT 1 FROM public.comandas k WHERE k.appointment_id = _appointment_id AND k.status = 'closed') THEN
    RETURN 'COMANDA_FECHADA';
  END IF;
  -- devolvido, a caminho ou contestado
  IF EXISTS (SELECT 1 FROM public.customer_payments p
              WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
                AND (p.refunded_cents > 0 OR p.status = 'CHARGEBACK'
                     OR EXISTS (SELECT 1 FROM public.customer_payment_refunds r
                                 WHERE r.payment_id = p.id AND r.status IN ('RESERVED', 'PENDING'))
                     OR EXISTS (SELECT 1 FROM public.customer_payment_refund_attempts t
                                 WHERE t.payment_id = p.id AND t.status IN ('REQUESTED', 'PROCESSING'))))
     OR EXISTS (SELECT 1 FROM public.finance_entries f JOIN public.finance_entries d ON d.devolve_receita_id = f.id
                 WHERE f.appointment_id = _appointment_id AND f.kind = 'income') THEN
    RETURN 'JA_DEVOLVIDO';
  END IF;
  IF EXISTS (SELECT 1 FROM public.commissions c
              WHERE c.status = 'paid'
                AND (c.appointment_id = _appointment_id
                     OR c.diferenca_de = (SELECT o.id FROM public.commissions o WHERE o.appointment_id = _appointment_id))) THEN
    RETURN 'COMISSAO_PAGA';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_pontos_do_atendimento(_appointment_id) g
               LEFT JOIN public.loyalty_accounts c ON c.shop_id = g.shop_id AND c.client_id = g.client_id
              WHERE coalesce(c.points, 0) < g.pontos OR coalesce(c.cashback_cents, 0) < g.cashback_centavos) THEN
    RETURN 'PONTOS_USADOS';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_por_que_nao_desfaz_conclusao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a gerência não vê comissão (20261124003146): para ela, o motivo vira "fale com a dona"
CREATE FUNCTION private.brizu_recusa_de_desfazer(_code text, _dona boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object('ok', false, 'dona', _dona,
                            'code', CASE WHEN _code = 'COMISSAO_PAGA' AND NOT _dona THEN 'FALE_COM_A_DONA' ELSE _code END)
$$;
REVOKE ALL ON FUNCTION private.brizu_recusa_de_desfazer(text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- o que a tela mostra antes de confirmar. Não trava nem muda nada
CREATE FUNCTION public.brizu_ver_desfazer_conclusao(_appointment_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  a record;
  v_dona boolean;
  v_nao text;
BEGIN
  SELECT x.shop_id, x.survey_sent_at, x.review_request_sent_at INTO a FROM public.appointments x WHERE x.id = _appointment_id;
  IF auth.uid() IS NULL OR a.shop_id IS NULL OR public.brizu_gerencia_da_loja(a.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(a.shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  v_dona := public.brizu_dona_da_loja(a.shop_id, auth.uid()) IS TRUE;
  v_nao := private.brizu_por_que_nao_desfaz_conclusao(_appointment_id);
  IF v_nao IS NOT NULL THEN
    RETURN private.brizu_recusa_de_desfazer(v_nao, v_dona);
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'receita', EXISTS (SELECT 1 FROM public.finance_entries f
                        WHERE f.appointment_id = _appointment_id AND f.kind = 'income' AND f.external_ref IS NULL),
    'pontos', EXISTS (SELECT 1 FROM private.brizu_pontos_do_atendimento(_appointment_id)),
    'material', EXISTS (SELECT 1 FROM public.actual_consumptions c WHERE c.appointment_id = _appointment_id),
    'pacote', EXISTS (SELECT 1 FROM private.sessoes_atendidas_do_pacote s WHERE s.appointment_id = _appointment_id),
    'pesquisa_enviada', a.survey_sent_at IS NOT NULL OR a.review_request_sent_at IS NOT NULL);
END;
$$;
COMMENT ON FUNCTION public.brizu_ver_desfazer_conclusao(uuid) IS
  'O que volta ao desfazer a conclusão, ou por que não dá. Dona, sócia, administração e gerência; os outros: NAO_ENCONTRADO.';
REVOKE ALL ON FUNCTION public.brizu_ver_desfazer_conclusao(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ver_desfazer_conclusao(uuid) TO authenticated;

CREATE FUNCTION public.brizu_desfazer_conclusao(_appointment_id uuid, _motivo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_motivo text := btrim(coalesce(_motivo, ''));
  v_loja uuid;
  v_dona boolean;
  a record;
  v_nao text;
  v_receita record;
  v_execucao record;
  v_volta public.appointment_status;
  v_hex text := replace(_appointment_id::text, '-', '');
  v_saida record;
  v_pontos record;
  v_detalhes jsonb;
  v_aviso_antes text := coalesce(current_setting('brizu.avisar_cliente', true), '');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  -- antes de travar: quem não pode não segura o atendimento de ninguém, e não descobre o que existe
  SELECT x.shop_id INTO v_loja FROM public.appointments x WHERE x.id = _appointment_id;
  IF v_loja IS NULL OR public.brizu_gerencia_da_loja(v_loja, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF length(v_motivo) < 3 OR length(v_motivo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
  END IF;
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- a ordem de quem conclui e de quem fecha a comanda: atendimento, pagamento online, produtos, pontos. As comissões por
  -- último e por id, como quem paga e quem corrige
  SELECT x.id, x.shop_id, x.status, x.survey_sent_at, x.review_request_sent_at
    INTO a FROM public.appointments x WHERE x.id = _appointment_id FOR UPDATE;
  IF NOT FOUND OR a.shop_id IS DISTINCT FROM v_loja OR public.brizu_gerencia_da_loja(v_loja, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- segundo toque: a última mudança de situação já foi esta
  IF a.status <> 'completed' AND 'desfazer_conclusao' = (
       SELECT h.origem FROM public.appointment_status_history h
        WHERE h.appointment_id = _appointment_id AND h.evento = 'status' ORDER BY h.criado_em DESC, h.id DESC LIMIT 1) THEN
    RETURN jsonb_build_object('ok', true, 'ja_desfeita', true, 'status', a.status::text);
  END IF;
  PERFORM private.brizu_travar_pago_online(_appointment_id);
  PERFORM 1 FROM public.products p
    WHERE p.shop_id = v_loja
      AND p.id IN (SELECT c.product_id FROM public.actual_consumptions c WHERE c.appointment_id = _appointment_id)
    ORDER BY p.id FOR UPDATE;
  PERFORM 1 FROM public.loyalty_accounts l
    WHERE (l.shop_id, l.client_id) IN (SELECT g.shop_id, g.client_id FROM private.brizu_pontos_do_atendimento(_appointment_id) g)
    ORDER BY l.id FOR UPDATE;
  PERFORM 1 FROM public.commissions c
    WHERE c.appointment_id = _appointment_id
       OR c.diferenca_de = (SELECT o.id FROM public.commissions o WHERE o.appointment_id = _appointment_id)
    ORDER BY c.id FOR UPDATE;

  v_dona := public.brizu_dona_da_loja(v_loja, v_uid) IS TRUE;
  v_nao := private.brizu_por_que_nao_desfaz_conclusao(_appointment_id);
  IF v_nao IS NOT NULL THEN
    RETURN private.brizu_recusa_de_desfazer(v_nao, v_dona);
  END IF;

  -- quem concluiu e quando sai com a execução: fica guardado no histórico
  SELECT r.recorded_by, r.completed_at INTO v_execucao
    FROM public.appointment_consumption_runs r WHERE r.appointment_id = _appointment_id;
  SELECT f.id, f.amount_cents INTO v_receita
    FROM public.finance_entries f
   WHERE f.appointment_id = _appointment_id AND f.kind = 'income' AND f.external_ref IS NULL;
  v_detalhes := jsonb_strip_nulls(jsonb_build_object(
    'concluido_por', v_execucao.recorded_by, 'concluido_em', private.brizu_concluido_em(_appointment_id),
    'receita_centavos', v_receita.amount_cents));

  -- a situação de antes da conclusão; sem registro, confirmado
  SELECT h.de INTO v_volta FROM public.appointment_status_history h
   WHERE h.appointment_id = _appointment_id AND h.para = 'completed' AND h.de IS DISTINCT FROM h.para
   ORDER BY h.criado_em DESC, h.id DESC LIMIT 1;
  IF v_volta IS NULL OR v_volta NOT IN ('pending', 'confirmed') THEN
    v_volta := 'confirmed';
  END IF;

  -- receita
  IF v_receita.id IS NOT NULL THEN
    PERFORM private.brizu_tirar_do_livro(v_receita.id, _appointment_id, NULL, 0, 'conclusao_desfeita');
  END IF;

  -- material: entra de volta o que saiu. A chave da saída muda de nome, senão concluir de novo não baixaria nada
  -- (mesma pessoa) ou daria erro (outra pessoa)
  FOR v_saida IN
    SELECT m.id, m.product_id, m.quantity, m.idempotency_key
      FROM public.actual_consumptions c
      JOIN public.stock_movements m
        ON m.shop_id = c.shop_id AND m.product_id = c.product_id AND m.kind = 'out'
       AND m.idempotency_key = 'appt_' || v_hex || '_' || replace(c.product_id::text, '-', '')
     WHERE c.appointment_id = _appointment_id
     ORDER BY m.product_id
  LOOP
    INSERT INTO public.stock_movements (shop_id, product_id, kind, quantity, reason, created_by)
    VALUES (v_loja, v_saida.product_id, 'in', v_saida.quantity, 'Conclusão desfeita', v_uid);
    UPDATE public.stock_movements m
       SET idempotency_key = v_saida.idempotency_key || '_desfeita_' || replace(v_saida.id::text, '-', '')
     WHERE m.id = v_saida.id;
  END LOOP;
  DELETE FROM public.actual_consumptions c WHERE c.appointment_id = _appointment_id;
  DELETE FROM public.appointment_consumption_runs r WHERE r.appointment_id = _appointment_id;

  -- pontos: sai exatamente o que entrou, não o percentual de hoje
  FOR v_pontos IN SELECT g.* FROM private.brizu_pontos_do_atendimento(_appointment_id) g ORDER BY g.client_id LOOP
    INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id, created_by)
    VALUES (v_pontos.shop_id, v_pontos.client_id, 'adjust', -v_pontos.pontos, -v_pontos.cashback_centavos, 'Conclusão desfeita',
            _appointment_id, v_uid);
  END LOOP;

  -- a situação. Comissão, pacote e confiança do cliente seguem por gatilho
  PERFORM set_config('brizu.avisar_cliente', 'off', true);
  UPDATE public.appointments x SET status = v_volta WHERE x.id = _appointment_id;
  PERFORM set_config('brizu.avisar_cliente', v_aviso_antes, true);
  -- o aviso no aparelho iria também para o cliente: o deste evento não sai
  DELETE FROM public.outbox_events o
   USING public.domain_events e
   WHERE e.id = o.event_id AND o.channel = 'push' AND o.status = 'PENDING'
     AND e.aggregate_id = _appointment_id AND e.event_type = 'APPOINTMENT_STATUS_CHANGED' AND e.created_at = now();

  -- o gatilho do histórico já gravou quem mudou; aqui entram o rótulo, o motivo e o que voltou
  UPDATE public.appointment_status_history h
     SET origem = 'desfazer_conclusao', motivo = v_motivo, detalhes = v_detalhes
   WHERE h.id = (SELECT u.id FROM public.appointment_status_history u
                  WHERE u.appointment_id = _appointment_id AND u.evento = 'status' AND u.de = 'completed' AND u.para = v_volta
                  ORDER BY u.criado_em DESC, u.id DESC LIMIT 1);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conclusao_desfeita_sem_historico' USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object('ok', true, 'ja_desfeita', false, 'status', v_volta::text,
                            'pesquisa_enviada', a.survey_sent_at IS NOT NULL OR a.review_request_sent_at IS NOT NULL);
END;
$$;
COMMENT ON FUNCTION public.brizu_desfazer_conclusao(uuid, text) IS
  'Desfaz a conclusão com motivo: receita, pontos e material voltam numa transação só; comissão e pacote, pelos gatilhos. Dona, sócia, administração e gerência, no dia ou até 3 horas depois. Repetir é inofensivo.';
REVOKE ALL ON FUNCTION public.brizu_desfazer_conclusao(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_conclusao(uuid, text) TO authenticated;

COMMIT;
