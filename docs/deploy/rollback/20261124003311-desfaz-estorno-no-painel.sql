-- Desfaz 20261124003311 (estorno feito no painel). Primeiro o app volta, depois este arquivo. A 20261124003396 sai antes.
-- O que já foi registrado FICA: o cliente recebeu, e o livro está certo. Duas coisas o esquema antigo não sabe dizer:
--   - quanto do repasse voltou num estorno do painel: vai para a chave do estorno, e a migração reaplicada o lê de volta;
--   - que o valor de uma devolução que falhou está com a plataforma: o app antigo o mostraria à dona como dinheiro dela.
--     Sai do aviso dela, e os ids aparecem abaixo: anote-os e refaça o repasse pelo painel da Stripe.
-- Enquanto estiver desfeita, não devolva pelo painel: volta a ser só alerta.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE v_ids text;
BEGIN
  SELECT string_agg(r.stripe_refund_id, ', ' ORDER BY r.updated_at) INTO v_ids
    FROM public.customer_payment_refunds AS r
   WHERE r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NOT NULL AND r.repasse_refeito_em IS NULL
     AND coalesce(r.repasse_cents, r.amount_cents) > 0;
  IF v_ids IS NOT NULL THEN
    RAISE WARNING 'devoluções que falharam, com o repasse a refazer pelo painel da Stripe: %', v_ids;
  END IF;
END $$;
UPDATE public.customer_payment_refunds SET conferida_em = now()
 WHERE status IN ('FAILED', 'CANCELED') AND conferida_em IS NULL
   AND (origem = 'painel' OR (stripe_refund_id IS NOT NULL AND repasse_refeito_em IS NULL));
UPDATE public.customer_payment_refunds SET idempotency_key = idempotency_key || ':' || repasse_cents
 WHERE origem = 'painel';

DROP TRIGGER brizu_contestacao_aberta_fica ON public.customer_payment_disputes;
DROP FUNCTION private.brizu_contestacao_aberta_fica();
DROP FUNCTION private.brizu_exportar_contestacoes(uuid, uuid[]);
COMMENT ON TABLE public.customer_payment_disputes IS
  'Contestações da cobrança online do cliente final, uma por id da Stripe. Escrita só por brizu_registrar_contestacao; leitura da dona e da sócia por brizu_contestacoes_da_loja.';

DROP FUNCTION public.brizu_reter_pagamento_tardio(uuid);
DROP FUNCTION public.brizu_registrar_estorno_do_painel(text, text, integer, text, integer, text);

-- as funções alteradas voltam pelo mesmo trecho, a partir da definição em vigor
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.brizu_cobranca_pendencias(integer)',
$de$    ORDER BY a.payment_hold_until ASC LIMIT p_limite)
  UNION ALL
  (SELECT DISTINCT 'reter', NULL::uuid, a.id
     FROM public.customer_payments p
     JOIN public.appointments a ON a.id = p.appointment_id
    WHERE p.provider = 'STRIPE' AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
      AND p.updated_at > now() - interval '30 days'
      AND a.status = 'no_show'
      -- a mesma conta de private.brizu_reter_pago_online: só o que ainda não está no retido. Outra receita: nada a reter
      AND private.brizu_pago_online_do_atendimento(a.id) > coalesce((
        SELECT CASE WHEN f.external_ref = 'retido:' || a.id AND f.comanda_id IS NULL
                    THEN f.amount_cents - (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries d
                                            WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')
                    ELSE 2147483647 END
          FROM public.finance_entries f WHERE f.appointment_id = a.id AND f.kind = 'income'), 0)
    LIMIT p_limite);$de$,
$para$    ORDER BY a.payment_hold_until ASC LIMIT p_limite);$para$);

SELECT pg_temp.trocar('public.brizu_ficar_com_o_valor(uuid)',
$de$AND e.conferida_em IS NULL
     AND e.origem = 'brizu' AND (e.stripe_refund_id IS NULL OR e.repasse_refeito_em IS NOT NULL);$de$,
$para$AND e.conferida_em IS NULL;$para$);

SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
$de$AND r.conferida_em IS NULL
     AND r.origem = 'brizu' AND (r.stripe_refund_id IS NULL OR r.repasse_refeito_em IS NOT NULL)
$de$,
$para$AND r.conferida_em IS NULL
$para$);

SELECT pg_temp.trocar('public.brizu_cancelar_e_devolver(uuid, uuid, integer)',
$de$    IF SQLERRM = 'REFUND_TRANSFER_PENDING' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'REPASSE_A_REFAZER');
    END IF;
    IF SQLERRM <> 'IDEMPOTENCY_KEY_REUSED' THEN$de$,
$para$    IF SQLERRM <> 'IDEMPOTENCY_KEY_REUSED' THEN$para$);

SELECT pg_temp.trocar('public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean)',
$de$    RAISE EXCEPTION 'PAYMENT_NOT_REFUNDABLE';
  END IF;
  IF private.brizu_repasse_a_refazer(_payment_id) > 0 THEN
    RAISE EXCEPTION 'REFUND_TRANSFER_PENDING';
  END IF;$de$,
$para$    RAISE EXCEPTION 'PAYMENT_NOT_REFUNDABLE';
  END IF;$para$);

SELECT pg_temp.trocar('public.brizu_aplicar_estorno(uuid, text, text, integer, text, text)',
$de$    -- não saiu: num cancelado ou falta, o que ficou com a loja é retido
    IF novo <> 'SUCCEEDED' THEN
      -- o cliente não recebeu: a linha que continua no livro diz onde o valor está
      UPDATE public.finance_entries AS f
         SET description = 'Repasse a refazer: a devolução falhou, e o valor está com o Brizu'
       WHERE f.shop_id = r.shop_id AND f.external_ref = 'estorno:' || r.id;$de$,
$para$    -- não saiu: num cancelado ou falta, o valor ficou com a loja
    IF novo <> 'SUCCEEDED' THEN$para$);

SELECT pg_temp.trocar('public.brizu_aplicar_estorno(uuid, text, text, integer, text, text)',
$de$    IF r.status IN ('FAILED', 'CANCELED') AND (r.stripe_refund_id IS NOT NULL OR _stripe_refund_id IS NULL) THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o cliente não recebeu, e o valor está com a plataforma$de$,
$para$    IF r.status IN ('FAILED', 'CANCELED') THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o dinheiro voltou ao saldo da cobrança$para$);

SELECT pg_temp.trocar('private.brizu_online_fora_do_livro(uuid)',
  'SELECT coalesce(sum(coalesce(e.repasse_cents, e.amount_cents)), 0) FROM public.customer_payment_refunds AS e',
  'SELECT coalesce(sum(e.amount_cents), 0) FROM public.customer_payment_refunds AS e');

CREATE OR REPLACE FUNCTION private.brizu_online_com_a_loja(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- só o confirmado: a devolução pedida ainda não saiu. Contestado conta como está até a 003310, para uma
  -- devolução ao lado dele não lançar o que é da contestação
  SELECT coalesce(sum(p.amount_cents - p.refunded_cents), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
$$;

CREATE OR REPLACE FUNCTION private.brizu_pago_online_do_atendimento(_appointment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(greatest(p.amount_cents - p.refunded_cents - coalesce((
           SELECT sum(e.amount_cents) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0), 0)), 0)::integer
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id
     AND p.provider <> 'LOCAL'
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK');
$$;
COMMENT ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento: pago menos devolvido menos devolução pedida. Contestado vale enquanto o repasse não voltar. Conta única da comanda, da conclusão e do caixa.';

DROP FUNCTION private.brizu_diferenca_do_repasse(uuid);
DROP FUNCTION private.brizu_repasse_a_refazer(uuid);
ALTER TABLE public.customer_payment_refunds
  DROP CONSTRAINT customer_payment_refunds_painel_diz_o_repasse,
  DROP COLUMN repasse_refeito_em,
  DROP COLUMN repasse_cents,
  DROP COLUMN origem;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
