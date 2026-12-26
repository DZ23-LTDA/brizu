-- Desfaz 20261124003310 (contestação registrada). Primeiro o app volta, depois este arquivo.
-- As contestações registradas se PERDEM aqui (na Stripe continuam). Os pagamentos contestados voltam ao estado que o já
-- devolvido manda, como era antes: sem isto, ficariam travados e valendo zero na comanda para sempre. Durante a
-- contestação, a própria Stripe recusa o estorno. As que ainda estão abertas saem no aviso abaixo: anote os ids e siga
-- por eles no painel da Stripe, porque o app antigo não mostra o prazo.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE v_abertas text;
BEGIN
  SELECT string_agg(d.stripe_dispute_id, ', ' ORDER BY d.prazo NULLS LAST) INTO v_abertas
    FROM public.customer_payment_disputes AS d WHERE d.situacao IN ('consulta', 'aberta');
  IF v_abertas IS NOT NULL THEN
    RAISE WARNING 'contestações ainda abertas, acompanhe no painel da Stripe: %', v_abertas;
  END IF;
END $$;

UPDATE public.customer_payments AS p
   SET status = CASE WHEN p.refunded_cents >= p.amount_cents THEN 'REFUNDED'
                     WHEN p.refunded_cents > 0 THEN 'PARTIALLY_REFUNDED' ELSE 'PAID' END,
       updated_at = statement_timestamp()
 WHERE p.status = 'CHARGEBACK'
   AND EXISTS (SELECT 1 FROM public.customer_payment_disputes AS d WHERE d.payment_id = p.id);

DROP FUNCTION public.brizu_devolucoes_que_falharam(uuid);
CREATE FUNCTION public.brizu_devolucoes_que_falharam(_shop_id uuid)
    RETURNS TABLE (estorno_id uuid, pagamento_id uuid, atendimento_id uuid, cliente text, inicio timestamptz,
                   situacao text, valor_cents integer, fora_do_livro_cents integer, pode_devolver boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT r.id, p.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, a.status::text,
         least(r.amount_cents, p.amount_cents - p.refunded_cents),
         -- só o que entraria como receita NOVA: o que cabe na que já existe não muda o total do Financeiro
         coalesce(greatest(least(r.amount_cents, o.fora_cents) - o.cabe_cents, 0), 0),
         public.brizu_dona_da_loja(_shop_id, auth.uid())
    FROM public.customer_payment_refunds AS r
    JOIN public.customer_payments AS p ON p.id = r.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
    LEFT JOIN LATERAL private.brizu_online_fora_do_livro(a.id) AS o ON true
   WHERE r.shop_id = _shop_id AND r.status IN ('FAILED', 'CANCELED') AND r.conferida_em IS NULL
     AND public.is_shop_manager(_shop_id, auth.uid())
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED') AND p.amount_cents > p.refunded_cents
     -- quem tentou de novo depois da falha já sabe: vale a última tentativa
     AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds AS n
                      WHERE n.payment_id = r.payment_id AND n.id <> r.id AND n.created_at > r.updated_at)
   ORDER BY r.updated_at DESC, r.id
$$;
COMMENT ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) IS
  'Devoluções online que falharam, com o dinheiro ainda no estabelecimento e sem nova tentativa. Lê a gestão; pode_devolver só para a dona e a sócia.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) TO authenticated;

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
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED');
$$;
COMMENT ON FUNCTION private.brizu_pago_online_do_atendimento(uuid) IS
  'Centavos pagos online que ainda valem para o atendimento: pago menos devolvido menos devolução pedida. Contestado vale zero. Conta única da comanda, da conclusão e do caixa.';

DROP FUNCTION public.brizu_contestacoes_da_loja(uuid);
DROP FUNCTION public.brizu_contestacoes_a_conferir(integer);
DROP FUNCTION public.brizu_registrar_contestacao(text, text, text, integer, text, timestamptz, timestamptz, timestamptz);
DROP FUNCTION private.brizu_contestacao_do_pagamento(uuid);
DROP TABLE public.customer_payment_disputes;

COMMIT;
